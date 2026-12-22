import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkbenchService } from '../app/service.js';
import { Store } from '../app/store.js';
import { Secrets } from '../app/secrets.js';
import { AgentService } from '../app/agent.js';

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: s => Buffer.from('enc:' + Buffer.from(s).toString('base64')),
    decryptString: b => Buffer.from(b.toString().slice(4), 'base64').toString()
  };
}

function startHttp(t, handler) {
  return new Promise(resolve => {
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      let json = null;
      try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
      handler(req, res, json);
    });
    server.listen(0, '127.0.0.1', () => {
      t.after(() => new Promise(r => server.close(r)));
      resolve({ port: server.address().port, origin: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

test('unknown and removed legacy CLI commands are rejected', async () => {
  const service = new WorkbenchService({ store: { loadConfig: async () => ({}) } });
  await assert.rejects(service.call('readAnyFile', { path: '/private/file' }), /不支持/);
  await assert.rejects(service.call('chooseExecutable'), /不支持/);
  await assert.rejects(service.call('testAgent'), /不支持/);
  await assert.rejects(service.call('saveAgent'), /不支持/);
});

test('initial load returns only redacted settings without runtimes field', async () => {
  const service = new WorkbenchService({
    store: {
      loadConfig: async () => ({ jira: { url: 'https://jira.test', username: 'alice', keyRef: 'secret-ref' } }),
      load: async () => ({ drafts: [], history: [] })
    }
  });
  const state = await service.call('initialize');
  assert.equal(state.config.jira.hasToken, true);
  assert.equal('runtimes' in state, false);
  assert.equal(JSON.stringify(state).includes('secret-ref'), false);
  assert.deepEqual(state.config.ai, { providers: [], defaultModel: null });
});

test('private project defaults preserve old workspace data and reach JIRA connections', async () => {
  let config = { jira: { url: 'https://jira.example.test', username: 'alice', userKey: 'A', keyRef: 'ref' } }, loadedScope;
  const projects = [], opened = [];
  const service = new WorkbenchService({
    defaultProject: 'TEAM',
    store: { loadConfig: async () => config, saveConfig: async value => { config = value; }, load: async scope => { loadedScope = scope; return { drafts: [{ id: 'existing' }], history: [] }; } },
    secrets: { get: async () => 'fixture-token', put: async () => 'new-ref' },
    createJira: options => { projects.push(options.project); return { connect: async () => ({ user: { name: 'alice', key: 'A', timeZone: 'Asia/Shanghai' }, project: { key: 'TEAM' }, types: [] }) }; },
    openExternal: async url => opened.push(url)
  });
  assert.equal((await service.call('initialize')).state.drafts[0].id, 'existing');
  assert.deepEqual(loadedScope, { site: 'https://jira.example.test', project: 'TEAM', user: 'A' });
  await service.call('openIssue', { key: 'TEAM-123' });
  assert.deepEqual(opened, ['https://jira.example.test/browse/TEAM-123']);
  await assert.rejects(service.call('openIssue', { key: 'DEMO-123' }), /工单号无效/);
  await service.call('testJira', { url: config.jira.url, username: 'alice' });
  await service.call('saveJira', { url: config.jira.url, username: 'alice' });
  assert.equal(config.jira.projectKey, 'TEAM');
  assert(projects.every(project => project === 'TEAM'));
  service.defaultProject = 'DEMO';
  await service.call('initialize');
  assert.equal(loadedScope.project, 'TEAM');
});

test('view issue opens the configured JIRA detail URL directly', async () => {
  const opened = [];
  const service = new WorkbenchService({ store: { loadConfig: async () => ({ jira: { url: 'https://jira.example.test', username: 'alice', keyRef: 'ref' } }) }, secrets: { get: async () => 'fixture' }, createJira: () => ({}), openExternal: async url => opened.push(url) });
  await service.call('openIssue', { key: 'DEMO-105' }); assert.deepEqual(opened, ['https://jira.example.test/browse/DEMO-105']);
  await assert.rejects(service.call('openIssue', { key: 'https://unrelated.test' }), /工单号无效/); assert.equal(opened.length, 1);
});

test('legacy agent/modelServices are removed atomically while preserving jira and shared keyRefs', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pm-legacy-clean-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new Store(root);
  const secrets = new Secrets(join(root, 'credentials'), fakeSafeStorage());
  const jiraRef = await secrets.put('jira-token');
  const oldAgentRef = await secrets.put('old-agent-key');
  const oldSvcRef = await secrets.put('old-svc-key');
  const newAiRef = await secrets.put('new-ai-key');
  await store.saveConfig({
    jira: { url: 'https://jira.test', username: 'alice', keyRef: jiraRef },
    commonTypes: ['需求分析'],
    notesDirectory: '/notes',
    agent: { engine: 'Codex CLI', keyRef: oldAgentRef },
    modelServices: [
      { url: 'https://old.test', keyRef: oldSvcRef },
      { url: 'https://shared.test', keyRef: jiraRef },
      { url: 'https://new.test', keyRef: newAiRef }
    ],
    ai: {
      providers: [{ id: 'p1', name: 'New', format: 'openai-responses', baseUrl: 'https://new.test/v1', keyRef: newAiRef, models: [{ id: 'm1', contextWindow: null, thinkingLevel: 'default' }] }],
      defaultModel: { providerId: 'p1', modelId: 'm1' }
    }
  });
  const service = new WorkbenchService({ store, secrets });
  // 并发 initialize 与 saveCommonTypes 不得互相覆盖
  await Promise.all([
    service.call('initialize'),
    service.call('saveCommonTypes', { types: ['需求分析', '项目管理'] })
  ]);
  const saved = await store.loadConfig();
  assert.equal('agent' in saved, false);
  assert.equal('modelServices' in saved, false);
  assert.deepEqual(saved.commonTypes, ['需求分析', '项目管理']);
  assert.equal(saved.jira.keyRef, jiraRef);
  assert.equal(saved.notesDirectory, '/notes');
  const files = await readdir(join(root, 'credentials'));
  assert.equal(files.includes(`${oldAgentRef}.bin`), false);
  assert.equal(files.includes(`${oldSvcRef}.bin`), false);
  assert.equal(files.includes(`${jiraRef}.bin`), true);
  assert.equal(files.includes(`${newAiRef}.bin`), true);

  // 单旧字段经写入口也会被清除
  await store.saveConfig({ jira: { url: 'https://jira.test', keyRef: jiraRef }, agent: { engine: 'DSH CLI' } });
  await service.call('saveCommonTypes', { types: ['日常综合'] });
  assert.equal('agent' in (await store.loadConfig()), false);

  // secrets.remove 抛错不阻塞启动
  const brokenSecrets = { ...secrets, remove: async () => { throw new Error('disk denied'); } };
  await store.saveConfig({ jira: { url: 'https://jira.test', keyRef: jiraRef }, agent: { engine: 'Codex CLI', keyRef: '00000000-0000-4000-8000-000000000001' } });
  const tolerant = new WorkbenchService({ store, secrets: brokenSecrets });
  const initRes = await tolerant.call('initialize');
  assert.equal(initRes.config.jira.hasToken, true);
  assert.equal('agent' in (await store.loadConfig()), false);
});

test('aiSaveProvider / aiFetchModels / aiTestModel share URL-change & HTTPS key checks and clean up credentials', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pm-provider-svc-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new Store(root);
  const secrets = new Secrets(join(root, 'credentials'), fakeSafeStorage());
  const agent = new AgentService({ secrets });
  const service = new WorkbenchService({ store, secrets, agent });

  const hits1 = [];
  const s1 = await startHttp(t, (req, res) => {
    hits1.push({ url: req.url, auth: req.headers.authorization || null });
    res.setHeader('Content-Type', 'application/json');
    if (req.url.endsWith('/models')) res.end(JSON.stringify({ data: [{ id: 'm1' }] }));
    else res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }] }));
  });
  const hits2 = [];
  const s2 = await startHttp(t, (req, res) => {
    hits2.push({ url: req.url, auth: req.headers.authorization || null });
    res.setHeader('Content-Type', 'application/json');
    if (req.url.endsWith('/models')) res.end(JSON.stringify({ data: [{ id: 'm2' }] }));
    else res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }] }));
  });

  // HTTPS 缺密钥三接口统一前置拦截
  for (const fn of [
    () => service.call('aiSaveProvider', { provider: { name: 'H', format: 'openai-chat-completions', baseUrl: 'https://api.example.com/v1', models: [] }, apiKey: '' }),
    () => service.call('aiFetchModels', { baseUrl: 'https://api.example.com/v1', apiKey: '' }),
    () => service.call('aiTestModel', { baseUrl: 'https://api.example.com/v1', format: 'openai-chat-completions', model: { id: 'm1' }, apiKey: '' })
  ]) {
    await assert.rejects(fn, err => err.code === 'MODEL_KEY_MISSING');
  }

  // 保存本地 HTTP 带密钥供应商
  const saved = await service.call('aiSaveProvider', {
    provider: { name: 'P1', format: 'openai-chat-completions', baseUrl: `${s1.origin}/v1`, models: [{ id: 'm1', contextWindow: 131072, thinkingLevel: 'default', isDefault: true }] },
    apiKey: 'sk-old-111'
  });
  const p1Id = saved.ai.providers[0].id;
  assert.equal(saved.ai.providers[0].hasApiKey, true);
  assert.equal('keyRef' in saved.ai.providers[0], false);
  assert.equal((await readFile(join(root, 'settings.json'), 'utf8')).includes('sk-old-111'), false);

  // 仅增减尾斜杠（等价 URL）留空密钥不误报
  await service.call('aiFetchModels', { providerId: p1Id, baseUrl: `${s1.origin}/v1/`, apiKey: '' });
  assert.equal(hits1[0].auth, 'Bearer sk-old-111');

  // 改 URL 为端口 2 留空密钥未确认 -> 三接口统一抛 MODEL_URL_CHANGED_CONFIRM_REQUIRED 且端口 2 收到 0 次请求
  for (const fn of [
    () => service.call('aiSaveProvider', { provider: { id: p1Id, name: 'P1', format: 'openai-chat-completions', baseUrl: `${s2.origin}/v1`, models: [] }, apiKey: '' }),
    () => service.call('aiFetchModels', { providerId: p1Id, baseUrl: `${s2.origin}/v1`, apiKey: '' }),
    () => service.call('aiTestModel', { providerId: p1Id, baseUrl: `${s2.origin}/v1`, format: 'openai-chat-completions', model: { id: 'm1' }, apiKey: '' })
  ]) {
    await assert.rejects(fn, err => err.code === 'MODEL_URL_CHANGED_CONFIRM_REQUIRED');
  }
  assert.equal(hits2.length, 0);

  // confirmReuseKey: true 放行并携带原 Bearer 头
  await service.call('aiFetchModels', { providerId: p1Id, baseUrl: `${s2.origin}/v1`, apiKey: '', confirmReuseKey: true });
  assert.equal(hits2[0].auth, 'Bearer sk-old-111');

  // 反例：改 URL + 输入新密钥（未传 confirmReuseKey）直接放行并携带新 Bearer 头
  await service.call('aiFetchModels', { providerId: p1Id, baseUrl: `${s2.origin}/v1`, apiKey: 'sk-new-222' });
  assert.equal(hits2[1].auth, 'Bearer sk-new-222');

  // 覆盖密钥删除旧 .bin
  const oldRef = (await store.loadConfig()).ai.providers[0].keyRef;
  await service.call('aiSaveProvider', {
    provider: { id: p1Id, name: 'P1', format: 'openai-chat-completions', baseUrl: `${s2.origin}/v1`, models: [{ id: 'm1', isDefault: true }] },
    apiKey: 'sk-new-222'
  });
  const afterRotateFiles = await readdir(join(root, 'credentials'));
  assert.equal(afterRotateFiles.includes(`${oldRef}.bin`), false);
  assert.equal(afterRotateFiles.length, 1);

  // 写盘失败回滚刚写入的新密钥文件
  const failingService = new WorkbenchService({
    store: { loadConfig: () => store.loadConfig(), updateConfig: async () => { throw new Error('disk full'); } },
    secrets,
    agent
  });
  await assert.rejects(failingService.call('aiSaveProvider', {
    provider: { id: p1Id, name: 'P1', format: 'openai-chat-completions', baseUrl: `${s2.origin}/v1`, models: [] },
    apiKey: 'sk-rollback-333'
  }), /disk full/);
  assert.deepEqual(await readdir(join(root, 'credentials')), afterRotateFiles);
});

test('default model linkage: cross-provider switch, non-default edit preserves default, uncheck clears, delete clears', async t => {
  const root = await mkdtemp(join(tmpdir(), 'pm-default-link-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new Store(root);
  const secrets = new Secrets(join(root, 'credentials'), fakeSafeStorage());
  const service = new WorkbenchService({ store, secrets });

  const sA = await service.call('aiSaveProvider', {
    provider: { name: 'A', format: 'openai-chat-completions', baseUrl: 'http://localhost:11434/v1', models: [{ id: 'a1', isDefault: true }, { id: 'a2' }] },
    apiKey: ''
  });
  const idA = sA.ai.providers[0].id;
  const sB = await service.call('aiSaveProvider', {
    provider: { name: 'B', format: 'openai-responses', baseUrl: 'http://127.0.0.1:8000/v1', models: [{ id: 'b1' }] },
    apiKey: 'sk-b'
  });
  const idB = sB.ai.providers.find(p => p.name === 'B').id;
  assert.deepEqual(sB.ai.defaultModel, { providerId: idA, modelId: 'a1' });

  // 编辑非默认供应商 B（未指定默认）不影响 A/a1
  const editedB = await service.call('aiSaveProvider', {
    provider: { id: idB, name: 'B-Renamed', format: 'openai-responses', baseUrl: 'http://127.0.0.1:8000/v1', models: [{ id: 'b1' }] },
    apiKey: ''
  });
  assert.deepEqual(editedB.ai.defaultModel, { providerId: idA, modelId: 'a1' });

  // 保留 a1 但取消默认标记 -> 清空 defaultModel
  const clearedA = await service.call('aiSaveProvider', {
    provider: { id: idA, name: 'A', format: 'openai-chat-completions', baseUrl: 'http://localhost:11434/v1', models: [{ id: 'a1', isDefault: false }, { id: 'a2' }] },
    apiKey: ''
  });
  assert.equal(clearedA.ai.defaultModel, null);

  // aiSetDefaultModel 独立切换、null 清空与非法报错
  const switched = await service.call('aiSetDefaultModel', { providerId: idB, modelId: 'b1' });
  assert.deepEqual(switched.ai.defaultModel, { providerId: idB, modelId: 'b1' });
  await assert.rejects(service.call('aiSetDefaultModel', { providerId: idB, modelId: 'missing' }), err => err.code === 'MODEL_CONFIGURATION');
  const clearedByNull = await service.call('aiSetDefaultModel', null);
  assert.equal(clearedByNull.ai.defaultModel, null);
  await service.call('aiSetDefaultModel', { providerId: idB, modelId: 'b1' });

  // 删除当前默认供应商 B -> 清空默认并删 .bin
  const deleted = await service.call('aiDeleteProvider', { providerId: idB });
  assert.equal(deleted.ai.defaultModel, null);
  assert.equal(deleted.ai.providers.length, 1);
  assert.deepEqual(await readdir(join(root, 'credentials')), []);
});

test('document commands use saved folder and paste import does not require a folder', async () => {
  const calls = [];
  const service = new WorkbenchService({ store: { loadConfig: async () => ({}), load: async () => ({ drafts: [], settings: {}, batches: [], history: [] }) }, batchImport: { parse: async (data, config, scope) => { calls.push({ data, config, scope }); return { outcome: 'empty', records: [] }; } } });
  assert.equal((await service.call('parseImport', { kind: 'paste', content: '实际工作' })).outcome, 'empty');
  assert.equal(calls[0].data.content, '实际工作');
  await assert.rejects(service.call('listDocuments'), /文档/);
  await assert.rejects(service.call('parseNote'), /不支持/);
});

test('批量只读月单选择排除普通结转工时，在本人同月综合工单中取最新一张', async () => {
  const candidate = { project: 'TEAM', typeId: '10002', assignee: 'A', created: '2026-12-01', title: '2026年12月综合工时' };
  const rows = [
    { ...candidate, key: 'TEAM-1', title: '2026年12月门户结转工时' },
    { ...candidate, key: 'TEAM-2', typeId: '10100' },
    { ...candidate, key: 'TEAM-3', assignee: 'B' },
    { ...candidate, key: 'TEAM-4', created: '2026-11-29' },
    { ...candidate, key: 'TEAM-5' }
  ];
  const service = new WorkbenchService({
    defaultProject: 'TEAM',
    store: { loadConfig: async () => ({ jira: { url: 'https://jira.example.test', username: 'alice', keyRef: 'ref' } }) },
    secrets: { get: async () => 'fixture' },
    createJira: () => ({ connect: async () => ({ user: { name: 'alice', key: 'A' } }), searchMonthly: async () => rows })
  });
  assert.equal((await service.call('findMonthly', { month: '2026-12' })).key, 'TEAM-5');
  assert.equal(await service.call('findMonthly', { month: '2026-11' }), null);
});
