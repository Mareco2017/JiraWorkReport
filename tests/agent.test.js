import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentService } from '../app/agent.js';

function startServer(t, handler) {
  return new Promise(resolve => {
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let jsonBody = null;
      try { jsonBody = rawBody ? JSON.parse(rawBody) : null; } catch {}
      await handler(req, res, { rawBody, jsonBody });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      t.after(() => new Promise(r => server.close(r)));
      resolve({ server, port, origin: `http://127.0.0.1:${port}` });
    });
  });
}

function makeSecrets(map = {}) {
  return {
    get: async ref => {
      if (!(ref in map)) throw Object.assign(new Error('not found'), { code: 'INVALID_CREDENTIAL_REFERENCE' });
      return map[ref];
    }
  };
}

test('default timeouts match specification (30s models / 60s test & suggest / 180s extract)', () => {
  const agent = new AgentService({ secrets: makeSecrets() });
  assert.equal(agent.modelsTimeoutMs, 30000);
  assert.equal(agent.timeoutMs, 60000);
  assert.equal(agent.extractTimeoutMs, 180000);
});

test('listModels preserves baseUrl prefix, handles data/models/array shapes, dedupes and sorts', async t => {
  const seen = [];
  let mode = 'data';
  const { origin } = await startServer(t, (req, res) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || null });
    res.setHeader('Content-Type', 'application/json');
    if (mode === 'data') {
      res.end(JSON.stringify({ data: [{ id: 'qwen3-32b' }, { id: 'gpt-4.1-mini' }, { id: 'gpt-4.1-mini' }, { id: '' }] }));
    } else if (mode === 'models') {
      res.end(JSON.stringify({ models: [{ id: 'b-model' }, { id: 'a-model' }] }));
    } else {
      res.end(JSON.stringify(['z-model', { id: 'c-model' }]));
    }
  });
  const agent = new AgentService({ secrets: makeSecrets({ k1: 'sk-test-1' }) });

  const r1 = await agent.listModels({ baseUrl: `${origin}/proxy/v1/`, keyRef: 'k1' });
  assert.deepEqual(r1.models.map(m => m.id), ['gpt-4.1-mini', 'qwen3-32b']);
  assert.deepEqual(seen[0], { method: 'GET', url: '/proxy/v1/models', auth: 'Bearer sk-test-1' });

  mode = 'models';
  const r2 = await agent.listModels({ baseUrl: `${origin}/proxy/v1` });
  assert.deepEqual(r2.models.map(m => m.id), ['a-model', 'b-model']);
  assert.equal(seen[1].auth, null);

  mode = 'array';
  const r3 = await agent.listModels({ baseUrl: `${origin}/proxy/v1` });
  assert.deepEqual(r3.models.map(m => m.id), ['c-model', 'z-model']);
});

test('aiTestModel sends fictional probe with thinkingLevel and passes on valid JSON without typeMapping', async t => {
  const bodies = [];
  const { origin } = await startServer(t, (req, res, { jsonBody }) => {
    bodies.push({ url: req.url, body: jsonBody });
    res.setHeader('Content-Type', 'application/json');
    if (req.url.endsWith('/chat/completions')) {
      res.end(JSON.stringify({ choices: [{ message: { content: '```json\n{"ok":true}\n```' }, finish_reason: 'stop' }] }));
    } else {
      res.end(JSON.stringify({ output_text: '{"ok":true}' }));
    }
  });
  const agent = new AgentService({ secrets: makeSecrets() });

  const r1 = await agent.test({
    baseUrl: `${origin}/v1`,
    format: 'openai-chat-completions',
    model: { id: 'm1', thinkingLevel: 'low', contextWindow: null }
  });
  assert.deepEqual(r1, { ok: true, modelId: 'm1', format: 'openai-chat-completions' });
  assert.equal(bodies[0].body.reasoning_effort, 'low');

  const r2 = await agent.test({
    baseUrl: `${origin}/v1`,
    format: 'openai-responses',
    model: { id: 'm2', thinkingLevel: 'default', contextWindow: null }
  });
  assert.deepEqual(r2, { ok: true, modelId: 'm2', format: 'openai-responses' });
  assert.equal('reasoning' in bodies[1].body, false);
});

test('dual protocols map all 5 thinking levels, strip unrelated suggest fields, handle 400 fallback vs normal 400, and extract Responses output', async t => {
  const calls = [];
  let chatMode = 'normal';
  const { origin } = await startServer(t, (req, res, { jsonBody }) => {
    calls.push({ url: req.url, body: jsonBody });
    res.setHeader('Content-Type', 'application/json');
    if (req.url.endsWith('/chat/completions')) {
      if (chatMode === 'fallback-400' && jsonBody.response_format) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: 'response_format json_object is not supported' } }));
        return;
      }
      if (chatMode === 'normal-400') {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: 'invalid parameter: temperature' } }));
        return;
      }
      if (chatMode === 'embedded-error') {
        res.end(JSON.stringify({ error: { message: 'upstream failed' } }));
        return;
      }
      if (chatMode === 'array-content') {
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: [
                { type: 'text', text: '{"suggestions":[{"id":"1",' },
                { type: 'text', text: '"type":"需求分析","task":"需求调研及分析"}]}' }
              ]
            },
            finish_reason: 'stop'
          }]
        }));
        return;
      }
      const payload = jsonBody.messages[1].content.includes('sourceLines')
        ? { records: [{ title: '梳理需求', day: '2026-12-21', hours: 2, type: '需求分析', startLine: 1, endLine: 1, evidence: '梳理需求', evidenceOccurrence: 1 }] }
        : { suggestions: [{ id: '1', type: '需求分析', task: '需求调研及分析' }] };
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) }, finish_reason: 'stop' }] }));
      return;
    }
    // Responses API: return output[] with reasoning item + message/output_text (no top-level output_text)
    const payload = jsonBody.input.includes('sourceLines')
      ? { records: [{ title: '梳理需求', day: '2026-12-21', hours: 2, type: '需求分析', startLine: 1, endLine: 1, evidence: '梳理需求', evidenceOccurrence: 1 }] }
      : { suggestions: [{ id: '1', type: '需求分析', task: '需求调研及分析' }] };
    if (chatMode === 'embedded-error') {
      res.end(JSON.stringify({ error: { message: 'upstream failed' } }));
      return;
    }
    res.end(JSON.stringify({
      output: [
        { type: 'reasoning', summary: [{ type: 'summary_text', text: 'thinking...' }] },
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(payload) }] }
      ]
    }));
  });

  const agent = new AgentService({ secrets: makeSecrets() });
  const records = [{ id: '1', title: '梳理报表权限', day: '2026-12-21', issue: 'DEMO-999' }];

  // 遍历 5 档思考等级
  for (const level of ['default', 'none', 'low', 'medium', 'high']) {
    calls.length = 0;
    const chatRes = await agent.suggest(records, {
      provider: { baseUrl: `${origin}/v1`, format: 'openai-chat-completions' },
      model: { id: 'm-chat', thinkingLevel: level, contextWindow: null }
    });
    assert.deepEqual(chatRes, [{ id: '1', type: '需求分析', task: '需求调研及分析' }]);
    assert.equal(calls[0].body.messages[1].content.includes('DEMO-999'), false, 'suggest 绝不发送工单号等无关字段');
    if (level === 'default') assert.equal('reasoning_effort' in calls[0].body, false);
    else assert.equal(calls[0].body.reasoning_effort, level);

    calls.length = 0;
    const respRes = await agent.suggest(records, {
      provider: { baseUrl: `${origin}/v1`, format: 'openai-responses' },
      model: { id: 'm-resp', thinkingLevel: level, contextWindow: null }
    });
    assert.deepEqual(respRes, [{ id: '1', type: '需求分析', task: '需求调研及分析' }]);
    assert.equal(calls[0].body.input.includes('DEMO-999'), false);
    if (level === 'default') assert.equal('reasoning' in calls[0].body, false);
    else assert.deepEqual(calls[0].body.reasoning, { effort: level });
  }

  // response_format 400 自动降级重试一次
  calls.length = 0;
  chatMode = 'fallback-400';
  const fb = await agent.suggest(records, {
    provider: { baseUrl: `${origin}/v1`, format: 'openai-chat-completions' },
    model: { id: 'm-chat', thinkingLevel: 'default', contextWindow: null }
  });
  assert.equal(calls.length, 2);
  assert.equal('response_format' in calls[0].body, true);
  assert.equal('response_format' in calls[1].body, false);
  assert.equal(fb.length, 1);

  // 普通业务 400 严禁重试（请求次数严格为 1）
  calls.length = 0;
  chatMode = 'normal-400';
  await assert.rejects(agent.suggest(records, {
    provider: { baseUrl: `${origin}/v1`, format: 'openai-chat-completions' },
    model: { id: 'm-chat', thinkingLevel: 'default', contextWindow: null }
  }));
  assert.equal(calls.length, 1);

  // 文本段数组 content
  chatMode = 'array-content';
  const arrRes = await agent.suggest(records, {
    provider: { baseUrl: `${origin}/v1`, format: 'openai-chat-completions' },
    model: { id: 'm-chat', thinkingLevel: 'default', contextWindow: null }
  });
  assert.equal(arrRes[0].type, '需求分析');

  // HTTP 200 内嵌 json.error
  chatMode = 'embedded-error';
  await assert.rejects(agent.suggest(records, {
    provider: { baseUrl: `${origin}/v1`, format: 'openai-chat-completions' },
    model: { id: 'm-chat', thinkingLevel: 'default', contextWindow: null }
  }));
  await assert.rejects(agent.suggest(records, {
    provider: { baseUrl: `${origin}/v1`, format: 'openai-responses' },
    model: { id: 'm-resp', thinkingLevel: 'default', contextWindow: null }
  }));
});

test('context window pre-flight blocks oversized request with 0 HTTP calls', async t => {
  let hits = 0;
  const { origin } = await startServer(t, (req, res) => {
    hits++;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      choices: [{
        message: { content: JSON.stringify({ records: [] }) },
        finish_reason: 'stop'
      }]
    }));
  });
  const agent = new AgentService({ secrets: makeSecrets() });
  await assert.rejects(
    agent.extract('梳理需求'.repeat(400), {
      provider: { baseUrl: `${origin}/v1`, format: 'openai-chat-completions' },
      model: { id: 'm1', thinkingLevel: 'default', contextWindow: 1024 }
    }),
    err => err.code === 'AI_CONTEXT_EXCEEDED'
  );
  assert.equal(hits, 0);

  // contextWindow 为 null 或大窗口时正常发请求
  await agent.extract('梳理需求'.repeat(400), {
    provider: { baseUrl: `${origin}/v1`, format: 'openai-chat-completions' },
    model: { id: 'm1', thinkingLevel: 'default', contextWindow: null }
  });
  assert.equal(hits, 1);
});

test('redirect: error, streaming limits (2MB vs 5MB), TLS errors, port refused, HTTP error mapping, and zero secret leak', async t => {
  const SECRET = 'sk-super-secret-leak-check-999';
  let targetHits = 0;
  const target = await startServer(t, (req, res) => {
    targetHits++;
    res.end('{}');
  });

  const closedServer = http.createServer();
  await new Promise(r => closedServer.listen(0, '127.0.0.1', r));
  const closedPort = closedServer.address().port;
  await new Promise(r => closedServer.close(r));

  let routeMode = 'redirect';
  const { origin } = await startServer(t, (req, res) => {
    if (routeMode === 'redirect') {
      res.statusCode = 302;
      res.setHeader('Location', `${target.origin}/stolen`);
      res.end();
      return;
    }
    if (routeMode === 'big-2.5mb') {
      res.setHeader('Content-Type', 'application/json');
      const pad = 'a'.repeat(Math.floor(2.5 * 1024 * 1024));
      if (req.url.endsWith('/models')) res.end(JSON.stringify({ data: [{ id: 'm1', note: pad }] }));
      else res.end(JSON.stringify({ choices: [{ message: { content: pad }, finish_reason: 'stop' }] }));
      return;
    }
    if (routeMode === 'big-5.1mb') {
      res.setHeader('Content-Type', 'application/json');
      res.end('{"data":[{"id":"m1","note":"' + 'a'.repeat(Math.ceil(5.1 * 1024 * 1024)) + '"}]}');
      return;
    }
    if (routeMode === '401') { res.statusCode = 401; res.end(`bad key ${SECRET}`); return; }
    if (routeMode === '403') { res.statusCode = 403; res.end(`forbidden ${SECRET}`); return; }
    if (routeMode === '404') { res.statusCode = 404; res.end('not found'); return; }
    if (routeMode === '405') { res.statusCode = 405; res.end('method not allowed'); return; }
    if (routeMode === '429') { res.statusCode = 429; res.end('rate limit'); return; }
    if (routeMode === 'model-404') { res.statusCode = 404; res.end(JSON.stringify({ error: { message: 'model_not_found: xyz' } })); return; }
    if (routeMode === 'length') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: '{"records":[' }, finish_reason: 'length' }] }));
      return;
    }
    if (routeMode === 'incomplete') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'incomplete', output: [] }));
      return;
    }
    if (routeMode === 'refusal') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: null, refusal: 'policy' }, finish_reason: 'stop' }] }));
      return;
    }
    if (routeMode === 'delay') {
      setTimeout(() => { res.setHeader('Content-Type', 'application/json'); res.end('{"data":[]}'); }, 250);
    }
  });

  const agent = new AgentService({ secrets: makeSecrets({ s: SECRET }), timeoutMs: 120, modelsTimeoutMs: 120, extractTimeoutMs: 120 });

  const expectNoLeak = async (promise, expectedCode) => {
    await assert.rejects(promise, err => {
      assert.equal(err.code, expectedCode, `got code=${err.code} msg=${err.message}`);
      assert.equal(err.message.includes(SECRET), false, 'error message must never leak API key');
      return true;
    });
  };

  // 302 redirect 阻断，跳转目标收到 0 次请求
  await expectNoLeak(agent.listModels({ baseUrl: `${origin}/v1`, keyRef: 's' }), 'MODEL_NETWORK_FAILED');
  assert.equal(targetHits, 0);

  // 关闭端口拒连
  await expectNoLeak(agent.listModels({ baseUrl: `http://127.0.0.1:${closedPort}/v1`, keyRef: 's' }), 'MODEL_NETWORK_FAILED');

  // 流式两档上限：2.5MB 在 extract/test 拦截、在 /models 放行；5.1MB 在 /models 拦截
  const fastAgent = new AgentService({ secrets: makeSecrets({ s: SECRET }) });
  routeMode = 'big-2.5mb';
  const okModels = await fastAgent.listModels({ baseUrl: `${origin}/v1`, keyRef: 's' });
  assert.equal(okModels.models[0].id, 'm1');
  await expectNoLeak(fastAgent.test({ baseUrl: `${origin}/v1`, format: 'openai-chat-completions', keyRef: 's', model: { id: 'm1', thinkingLevel: 'default' } }), 'MODEL_ENDPOINT_FAILED');
  routeMode = 'big-5.1mb';
  await expectNoLeak(fastAgent.listModels({ baseUrl: `${origin}/v1`, keyRef: 's' }), 'MODEL_ENDPOINT_FAILED');

  // HTTP 分类错误与零泄密
  for (const [mode, code] of [
    ['401', 'MODEL_AUTH_FAILED'],
    ['403', 'MODEL_AUTH_FAILED'],
    ['404', 'MODEL_ENDPOINT_FAILED'],
    ['405', 'MODEL_ENDPOINT_FAILED'],
    ['429', 'MODEL_RATE_LIMITED'],
    ['model-404', 'MODEL_UNAVAILABLE'],
    ['delay', 'MODEL_TIMEOUT']
  ]) {
    routeMode = mode;
    await expectNoLeak(agent.listModels({ baseUrl: `${origin}/v1`, keyRef: 's' }), code);
  }

  // length / incomplete / refusal
  routeMode = 'length';
  await expectNoLeak(fastAgent.extract('工作', { provider: { baseUrl: `${origin}/v1`, format: 'openai-chat-completions', keyRef: 's' }, model: { id: 'm1', thinkingLevel: 'default' } }), 'INVALID_EXTRACTION');
  routeMode = 'refusal';
  await expectNoLeak(fastAgent.extract('工作', { provider: { baseUrl: `${origin}/v1`, format: 'openai-chat-completions', keyRef: 's' }, model: { id: 'm1', thinkingLevel: 'default' } }), 'INVALID_EXTRACTION');
  routeMode = 'incomplete';
  await expectNoLeak(fastAgent.extract('工作', { provider: { baseUrl: `${origin}/v1`, format: 'openai-responses', keyRef: 's' }, model: { id: 'm1', thinkingLevel: 'default' } }), 'INVALID_EXTRACTION');

  // 自签证书 HTTPS -> MODEL_TLS_FAILED
  const certDir = mkdtempSync(join(tmpdir(), 'pm-tls-test-'));
  t.after(() => rmSync(certDir, { recursive: true, force: true }));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', join(certDir, 'k.pem'), '-out', join(certDir, 'c.pem'), '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  const tlsServer = https.createServer({ key: readFileSync(join(certDir, 'k.pem')), cert: readFileSync(join(certDir, 'c.pem')) }, (req, res) => { res.end('{"data":[]}'); });
  await new Promise(r => tlsServer.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => tlsServer.close(r)));
  const tlsPort = tlsServer.address().port;
  await expectNoLeak(fastAgent.listModels({ baseUrl: `https://127.0.0.1:${tlsPort}/v1`, keyRef: 's' }), 'MODEL_TLS_FAILED');
});
