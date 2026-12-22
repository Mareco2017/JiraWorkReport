import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RESPONSE_FORMATS,
  THINKING_LEVELS,
  normalizeBaseUrl,
  isPrivateOrLocalHost,
  validateProviderInput,
  validateModelInput,
  estimateTokens,
  assertContextBudget,
  resolveDefaultModel,
  emptyAiConfig,
  stripLegacyAiFields,
  publicAiConfig
} from '../app/ai-config.js';

test('normalizeBaseUrl accepts HTTPS, local and intranet HTTP, rejects public HTTP and malformed URLs', () => {
  const valid = [
    ['https://api.openai.com/v1/', 'https://api.openai.com/v1'],
    ['HTTPS://API.OpenAI.com:443/v1///', 'https://api.openai.com/v1'],
    ['https://models.acme.internal:443/v1', 'https://models.acme.internal/v1'],
    ['http://localhost:80/v1', 'http://localhost/v1'],
    ['http://localhost:11434/v1/', 'http://localhost:11434/v1'],
    ['http://127.0.0.1:8080/v1', 'http://127.0.0.1:8080/v1'],
    ['http://[::1]:11434/v1', 'http://[::1]:11434/v1'],
    ['http://10.0.1.5/v1', 'http://10.0.1.5/v1'],
    ['http://172.16.0.2/v1', 'http://172.16.0.2/v1'],
    ['http://172.31.255.1/v1', 'http://172.31.255.1/v1'],
    ['http://192.168.1.10/v1', 'http://192.168.1.10/v1'],
    ['http://169.254.0.1/v1', 'http://169.254.0.1/v1'],
    ['http://[fc00::1]/v1', 'http://[fc00::1]/v1'],
    ['http://[fd00::1]:8000/v1', 'http://[fd00::1]:8000/v1'],
    ['http://[fe80::1]/v1', 'http://[fe80::1]/v1'],
    ['http://box.local/v1', 'http://box.local/v1'],
    ['http://llm.internal/v1', 'http://llm.internal/v1'],
    ['http://ai.lan/v1', 'http://ai.lan/v1'],
    ['http://svc.home.arpa/v1', 'http://svc.home.arpa/v1'],
    ['http://gateway/v1', 'http://gateway/v1'],
  ];
  for (const [input, expected] of valid) {
    assert.equal(normalizeBaseUrl(input), expected, `expected ${input} -> ${expected}`);
  }

  const invalid = [
    '',
    'api.openai.com/v1',
    'http://api.openai.com/v1',
    'http://172.15.0.1/v1',
    'http://172.32.0.1/v1',
    'http://8.8.8.8/v1',
    'http://12345/v1',
    'https://u:p@api.example.com/v1',
    'https://api.example.com/v1?a=1',
    'https://api.example.com/v1#x',
    'file:///etc/passwd',
    'ftp://example.com',
  ];
  for (const input of invalid) {
    assert.throws(
      () => normalizeBaseUrl(input),
      err => err.code === 'MODEL_CONFIGURATION',
      `expected ${input} to be rejected`
    );
  }
  assert.equal(isPrivateOrLocalHost('[::1]'), true);
  assert.equal(isPrivateOrLocalHost('8.8.8.8'), false);
});

test('validateProviderInput and validateModelInput enforce format, duplicates, contextWindow and thinkingLevel', () => {
  assert.deepEqual(RESPONSE_FORMATS, ['openai-chat-completions', 'openai-responses']);
  assert.deepEqual(THINKING_LEVELS, ['default', 'none', 'low', 'medium', 'high']);

  const okModel = validateModelInput({ id: ' gpt-4.1-mini ', contextWindow: 1024 });
  assert.deepEqual(okModel, { id: 'gpt-4.1-mini', contextWindow: 1024, thinkingLevel: 'default' });
  assert.equal(validateModelInput({ id: 'm', contextWindow: '' }).contextWindow, null);
  assert.equal(validateModelInput({ id: 'm', contextWindow: null }).contextWindow, null);

  for (const badCtx of [1023, 0, -4096, 128000.5, 'abc', Infinity]) {
    assert.throws(
      () => validateModelInput({ id: 'm', contextWindow: badCtx }),
      err => err.code === 'MODEL_CONFIGURATION',
      `expected contextWindow=${String(badCtx)} to fail`
    );
  }
  for (const badThinking of ['max', 'auto', 'ultra']) {
    assert.throws(
      () => validateModelInput({ id: 'm', thinkingLevel: badThinking }),
      err => err.code === 'MODEL_CONFIGURATION'
    );
  }

  assert.throws(
    () => validateProviderInput({ name: '  ', format: 'openai-chat-completions', baseUrl: 'https://api.example.com/v1', models: [] }),
    err => err.code === 'MODEL_CONFIGURATION'
  );
  assert.throws(
    () => validateProviderInput({ name: 'A', format: 'anthropic', baseUrl: 'https://api.example.com/v1', models: [] }),
    err => err.code === 'MODEL_CONFIGURATION'
  );
  assert.throws(
    () => validateProviderInput({
      name: 'A',
      format: 'openai-chat-completions',
      baseUrl: 'https://api.example.com/v1',
      models: [{ id: 'gpt-4.1-mini' }, { id: 'gpt-4.1-mini' }]
    }),
    err => err.code === 'MODEL_CONFIGURATION'
  );
  assert.throws(
    () => validateProviderInput({
      name: 'A',
      format: 'openai-chat-completions',
      baseUrl: 'https://api.example.com/v1',
      models: [{ id: 'a1', isDefault: true }, { id: 'a2', isDefault: true }]
    }),
    err => err.code === 'MODEL_CONFIGURATION'
  );
});

test('estimateTokens and assertContextBudget account for CJK/ASCII weights, 256 frame overhead, and output reserve', () => {
  // 100 个中文字符 = ceil(100 * 1.5) = 150；100 个 ASCII 字符 = ceil(100 * 0.35) = 35
  const cjk = '测'.repeat(100);
  const ascii = 'a'.repeat(100);
  assert.equal(estimateTokens(cjk), 150);
  assert.equal(estimateTokens(ascii), 35);

  // 窗口 1024：预留 = min(4096, floor(1024 * 0.2)) = 204，帧开销 = 256，剩余文本预算 = 1024 - 204 - 256 = 564
  // 文本 400 个中文字符 -> 600 token（纯文本 < 1024，但叠加 256 + 204 = 1060 > 1024）
  assert.throws(
    () => assertContextBudget('测'.repeat(400), 1024),
    err => err.code === 'AI_CONTEXT_EXCEEDED'
  );
  // 同等 400 个 ASCII 字符 -> 140 token + 256 + 204 = 600 <= 1024，应放行
  assert.doesNotThrow(() => assertContextBudget('a'.repeat(400), 1024));
  // 临界精确通过：564 / 1.5 = 376 中文字符 -> 564 + 256 + 204 = 1024 放行，377 拦截
  assert.doesNotThrow(() => assertContextBudget('测'.repeat(376), 1024));
  assert.throws(() => assertContextBudget('测'.repeat(377), 1024), err => err.code === 'AI_CONTEXT_EXCEEDED');
  // null 不限制
  assert.doesNotThrow(() => assertContextBudget('测'.repeat(10000), null));
});

test('stripLegacyAiFields extracts unused legacy keyRefs without touching jira or new ai refs', () => {
  const config = {
    jira: { url: 'https://jira.test', keyRef: 'jira-ref' },
    commonTypes: ['需求分析'],
    agent: { engine: 'Codex CLI', keyRef: 'old-agent-ref' },
    modelServices: [
      { url: 'https://a.test', keyRef: 'old-svc-ref' },
      { url: 'https://b.test', keyRef: 'jira-ref' },
      { url: 'https://c.test', keyRef: 'new-ai-ref' }
    ],
    ai: {
      providers: [{ id: 'p1', name: 'P1', format: 'openai-responses', baseUrl: 'https://c.test/v1', keyRef: 'new-ai-ref', models: [{ id: 'm1', contextWindow: null, thinkingLevel: 'default' }] }],
      defaultModel: { providerId: 'p1', modelId: 'm1' }
    }
  };
  const { changed, removableKeyRefs } = stripLegacyAiFields(config);
  assert.equal(changed, true);
  assert.equal('agent' in config, false);
  assert.equal('modelServices' in config, false);
  assert.deepEqual(removableKeyRefs.sort(), ['old-agent-ref', 'old-svc-ref']);

  assert.equal(stripLegacyAiFields(config).changed, false);
  assert.deepEqual(resolveDefaultModel(config), {
    provider: config.ai.providers[0],
    model: config.ai.providers[0].models[0]
  });

  const pub = publicAiConfig(config.ai);
  assert.equal(pub.providers[0].hasApiKey, true);
  assert.equal('keyRef' in pub.providers[0], false);
  assert.deepEqual(emptyAiConfig(), { providers: [], defaultModel: null });
});
