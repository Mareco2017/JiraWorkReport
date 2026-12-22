const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const http = require('node:http');
const assert = require('node:assert/strict');

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: s => Buffer.from('enc:' + Buffer.from(s).toString('base64')),
    decryptString: b => Buffer.from(b.toString().slice(4), 'base64').toString()
  };
}

function startModelServer() {
  return new Promise(resolve => {
    let modelsDelayMs = 0;
    let modelList = ['gpt-4.1-mini', 'deepseek-reasoner'];
    const hits = { models: 0, completions: 0, lastAuth: null, lastUrl: null };
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      hits.lastAuth = req.headers.authorization || null;
      hits.lastUrl = req.url;
      res.setHeader('Content-Type', 'application/json');
      if (req.url.endsWith('/models')) {
        hits.models++;
        const send = () => res.end(JSON.stringify({ data: modelList.map(id => ({ id })) }));
        if (modelsDelayMs > 0) setTimeout(send, modelsDelayMs);
        else send();
        return;
      }
      hits.completions++;
      res.end(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }] }));
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        origin: `http://127.0.0.1:${server.address().port}`,
        hits,
        setModelList: list => { modelList = list; },
        setModelsDelay: ms => { modelsDelayMs = ms; }
      });
    });
  });
}

app.whenReady().then(async () => {
  const { Store } = await import('../app/store.js');
  const { Secrets } = await import('../app/secrets.js');
  const { AgentService } = await import('../app/agent.js');
  const { WorkbenchService } = await import('../app/service.js');

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'pm-settings-ui-'));
  app.setPath('userData', path.join(tmp, 'profile'));
  const modelServer1 = await startModelServer();
  const modelServer2 = await startModelServer();

  const store = new Store(tmp);
  const secrets = new Secrets(path.join(tmp, 'credentials'), fakeSafeStorage());
  const agent = new AgentService({ secrets });
  const service = new WorkbenchService({
    store,
    secrets,
    agent,
    today: () => '2026-12-22',
    documentsFactory: () => ({ list: async () => [], read: async () => '' }),
    createJira: () => ({
      connect: async () => ({ user: { name: 'tester', key: 'tester', timeZone: 'Asia/Shanghai' }, project: { key: 'DEMO' }, types: [] }),
      searchMonthly: async () => []
    })
  });

  // 预置 JIRA 连接
  await store.saveConfig({
    jira: { url: 'https://jira.fixture.invalid', username: 'tester', keyRef: await secrets.put('jira-token'), projectKey: 'DEMO' },
    commonTypes: ['需求分析']
  });

  let overrideParseError = null;
  let suspendParse = false;
  let releaseParse = null;

  ipcMain.handle('workbench:call', async (_, command, payload) => {
    try {
      if (command === 'parseImport') {
        if (suspendParse) {
          await new Promise(resolve => { releaseParse = resolve; });
        }
        if (overrideParseError) {
          return { ok: false, error: overrideParseError.message, code: overrideParseError.code };
        }
      }
      return { ok: true, value: await service.call(command, payload) };
    } catch (error) {
      return { ok: false, error: error.message, code: error.code, field: error.field };
    }
  });

  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 750,
    webPreferences: {
      preload: path.resolve('app/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  const errors = [];
  win.webContents.on('console-message', event => {
    if (event.level === 'error') errors.push(event.message);
  });
  const run = code => win.webContents.executeJavaScript(code);
  const wait = async (code, label = code) => {
    for (let i = 0; i < 200; i++) {
      if (await run(code)) return;
      await new Promise(r => setTimeout(r, 20));
    }
    throw new Error('UI wait timeout: ' + label);
  };

  await win.loadFile(path.resolve('app/ui/index.html'));
  await wait("Boolean(document.querySelector('[data-page=\"settings\"]'))");

  // TC-015: 默认进入 JIRA配置，拥有 settings-host 与二级子侧栏
  await run("document.querySelector('[data-page=\"settings\"]').click()");
  await wait("Boolean(document.querySelector('#settingsJiraPane:not([hidden]) .setting-panel'))");
  assert.equal(await run("document.querySelector('#content').classList.contains('settings-host')"), true);
  assert.equal(await run("document.querySelectorAll('.settings-sub-item').length"), 2);
  assert.equal(await run("document.querySelector('[data-settings-tab=\"jira\"]').classList.contains('active')"), true);

  // 切到供应商及模型（空态），验证无 DSH / Codex CLI 字样且空态 + 图标尺寸正常 (15px)
  await run("document.querySelector('[data-settings-tab=\"models\"]').click()");
  await wait("Boolean(document.querySelector('#settingsModelsPane:not([hidden]) .empty-state'))");
  const emptyText = await run("document.querySelector('#settingsModelsPane').textContent");
  assert.equal(/DSH|Codex/i.test(emptyText), false);
  const iconBox = await run("(() => { const s = document.querySelector('.empty-state button svg').getBoundingClientRect(); return [Math.round(s.width), Math.round(s.height)]; })()");
  assert.deepEqual(iconBox, [15, 15], '空状态新增按钮 + 图标尺寸必须为 15x15');

  // TC-001 + TC-016: 点击新增供应商 -> 校验表单交互（头像联动、自定义下拉框、API Key 显隐切换）
  await run("document.querySelector('[data-action=\"create\"]').click()");
  await wait("Boolean(document.querySelector('#providerName'))");
  assert.equal(await run("document.querySelector('#btnToggleKey').disabled"), true, '空输入框显隐按钮必须禁用');

  await run(`(() => {
    const set = (sel, val) => { const el = document.querySelector(sel); el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); };
    set('#providerName', '研发网关');
    set('#apiUrl', ${JSON.stringify(modelServer1.origin + '/v1')});
    set('#apiKey', 'sk-typed-check-123');
  })()`);
  assert.equal(await run("document.querySelector('#editorAvatar').textContent"), '研');
  assert.equal(await run("document.querySelector('#btnToggleKey').disabled"), false, '输入新密钥后显隐按钮应启用');
  await run("document.querySelector('#btnToggleKey').click()");
  assert.equal(await run("document.querySelector('#apiKey').type"), 'text');
  await run("document.querySelector('#btnToggleKey').click()");
  assert.equal(await run("document.querySelector('#apiKey').type"), 'password');

  // 自定义响应格式下拉框与键盘方向键
  await run("document.querySelector('#responseFormatTrigger').click()");
  await wait("Boolean(document.querySelector('.ui-select-menu'))");
  assert.equal(await run("document.querySelectorAll('.ui-select-option').length"), 2);
  // 验证离开页面时 dispose() 清理浮动下拉菜单及 settings-host / settings-product
  await run("document.querySelector('[data-page=\"project\"]').click()");
  await wait("Boolean(document.querySelector('#newRequirement'))");
  assert.equal(await run("document.querySelector('.ui-select-menu')"), null, '切离设置页必须销毁浮动菜单');
  assert.equal(await run("document.querySelector('#content').classList.contains('settings-host')"), false);
  assert.equal(await run("document.querySelector('#content').classList.contains('settings-product')"), false);

  // 重新进入供应商及模型并完成 TC-001 完整保存流程
  await run("document.querySelector('[data-page=\"settings\"]').click()");
  await wait("Boolean(document.querySelector('#settingsJiraPane:not([hidden])'))");
  await run("document.querySelector('[data-settings-tab=\"models\"]').click()");
  await wait("Boolean(document.querySelector('#settingsModelsPane:not([hidden]) [data-action=\"create\"]'))");
  await run("document.querySelector('[data-action=\"create\"]').click()");
  await wait("Boolean(document.querySelector('#providerName'))");
  await run(`(() => {
    const set = (sel, val) => { const el = document.querySelector(sel); el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); };
    set('#providerName', '内部模型网关');
    set('#apiUrl', ${JSON.stringify(modelServer1.origin + '/v1')});
    set('#apiKey', 'sk-demo-secret-001');
  })()`);

  // TC-008: 拉取模型延迟时按钮禁用防重复点击
  modelServer1.setModelsDelay(150);
  await run("document.querySelector('#btnFetchModels').click()");
  await wait("document.querySelector('#btnFetchModels').disabled === true");
  await run("document.querySelector('#btnFetchModels').click()"); // 重复点击不应发第二次请求
  await wait("Boolean(document.querySelector('#pickerMask'))");
  assert.equal(modelServer1.hits.models, 1);
  modelServer1.setModelsDelay(0);

  // 勾选 gpt-4.1-mini 并应用
  await run(`(() => {
    document.querySelector('[data-model="gpt-4.1-mini"]').click();
    document.querySelector('#pickerApply').click();
  })()`);
  await wait("!document.querySelector('#pickerMask')");
  assert.equal(await run("document.querySelectorAll('.model-edit-row').length"), 1);

  // 手动添加 custom-local-model
  await run("document.querySelector('#btnAddModel').click()");
  await run(`(() => {
    const ids = document.querySelectorAll('.model-edit-row [data-field="id"]');
    ids[1].value = 'custom-local-model';
    ids[1].dispatchEvent(new Event('input', { bubbles: true }));
  })()`);

  // 用上下文预设组合框选 128K -> 131072，思考等级选「中」
  await run("document.querySelector('.model-edit-row [data-action=\"ctx-preset\"]').click()");
  await wait("Boolean(document.querySelector('.ui-select-menu'))");
  await run("[...document.querySelectorAll('.ui-select-option')].find(el => el.textContent.includes('128K')).click()");
  assert.equal(await run("document.querySelector('.model-edit-row [data-field=\"context\"]').value"), '131072');

  await run("document.querySelector('.model-edit-row [data-field=\"thinking\"]').click()");
  await wait("Boolean(document.querySelector('.ui-select-menu'))");
  await run("[...document.querySelectorAll('.ui-select-option')].find(el => el.textContent.trim() === '中').click()");
  assert.equal(await run("document.querySelector('.model-edit-row [data-field=\"thinking\"]').textContent.trim()"), '中');

  // 测试连通性 + 设为默认 + 保存
  await run("document.querySelector('.model-edit-row [data-action=\"test\"]').click()");
  await wait("Boolean(document.querySelector('.model-row-feedback.ok'))");
  await run("document.querySelector('.model-edit-row [data-action=\"default\"]').click()");
  await run("document.querySelector('#btnEditorSave').click()");
  await wait("Boolean(document.querySelector('.provider-card.is-default'))");
  assert.match(await run("document.querySelector('.provider-card.is-default').textContent"), /内部模型网关.*默认.*gpt-4\.1-mini/);

  // 确认持久化与零密钥/keyRef 泄漏
  const diskSettings = await fs.readFile(path.join(tmp, 'settings.json'), 'utf8');
  assert.equal(diskSettings.includes('sk-demo-secret-001'), false);
  const reloadedCfg = await new Store(tmp).loadConfig();
  assert.equal(reloadedCfg.ai.providers[0].models.find(m => m.id === 'gpt-4.1-mini').contextWindow, 131072);
  assert.equal(reloadedCfg.ai.providers[0].models.find(m => m.id === 'gpt-4.1-mini').thinkingLevel, 'medium');

  // TC-016: 查看态只读 & 右上角仅「编辑」按钮；编辑已保存供应商空输入框显隐按钮禁用
  await run("document.querySelector('[data-open-mode=\"view\"]').click()");
  await wait("Boolean(document.querySelector('#btnSwitchEdit'))");
  assert.equal(await run("document.querySelector('#providerName').disabled"), true);
  assert.equal(await run("document.querySelector('#btnToggleKey').disabled"), true);
  assert.equal(await run("document.querySelectorAll('.topbar-actions button').length"), 1);

  await run("document.querySelector('#btnSwitchEdit').click()");
  await wait("Boolean(document.querySelector('#btnEditorSave'))");
  assert.equal(await run("document.querySelector('#btnToggleKey').disabled"), true, '已保存历史密钥留空时显隐按钮必须禁用');

  // TC-007 UI: 改地址留空密钥展开 #urlWarnBox 勾选确认沿用
  await run(`(() => {
    const el = document.querySelector('#apiUrl');
    el.value = ${JSON.stringify(modelServer2.origin + '/v1')};
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await run("document.querySelector('#btnFetchModels').click()");
  await wait("!document.querySelector('#urlWarnBox').hidden");
  assert.equal(modelServer2.hits.models, 0, '未确认沿用时新端口收到 0 次请求');
  await run("document.querySelector('#confirmReuseKey').click()");

  // TC-008 UI: 远端返回 gpt-4.1-mini、remote-new（不含 custom-local-model） -> 取消勾选一个、保留本地手动模型与参数
  modelServer2.setModelList(['gpt-4.1-mini', 'qwen3-32b']);
  await run("document.querySelector('#btnFetchModels').click()");
  await wait("Boolean(document.querySelector('#pickerMask'))");
  assert.equal(modelServer2.hits.lastAuth, 'Bearer sk-demo-secret-001');
  await run("document.querySelector('[data-model=\"qwen3-32b\"]').click()");
  await run("document.querySelector('#pickerApply').click()");
  await wait("!document.querySelector('#pickerMask')");
  const rowIds = await run("[...document.querySelectorAll('.model-edit-row [data-field=\"id\"]')].map(n => n.value)");
  assert.deepEqual(rowIds, ['gpt-4.1-mini', 'custom-local-model', 'qwen3-32b']);
  assert.equal(await run("document.querySelectorAll('.model-edit-row [data-field=\"context\"]')[0].value"), '131072');

  // TC-008 UI 对照：再次拉取并取消勾选 qwen3-32b -> qwen3-32b 应移除，custom-local-model 仍保留
  await run("document.querySelector('#btnFetchModels').click()");
  await wait("Boolean(document.querySelector('#pickerMask'))");
  await run("document.querySelector('[data-model=\"qwen3-32b\"]').click()");
  await run("document.querySelector('#pickerApply').click()");
  await wait("!document.querySelector('#pickerMask')");
  assert.deepEqual(
    await run("[...document.querySelectorAll('.model-edit-row [data-field=\"id\"]')].map(n => n.value)"),
    ['gpt-4.1-mini', 'custom-local-model']
  );

  // 保存后回到列表；TC-003: 删除弹窗取消无副作用，确认删除清空默认
  await run("document.querySelector('#btnEditorCancel').click()");
  await wait("Boolean(document.querySelector('.provider-card.is-default'))");
  await run("document.querySelector('[data-delete-provider]').click()");
  await wait("Boolean(document.querySelector('#delProviderMask'))");
  await run("document.querySelector('#btnDelProviderCancel').click()");
  await wait("!document.querySelector('#delProviderMask')");
  assert.equal(await run("document.querySelectorAll('.provider-card').length"), 1);

  await run("document.querySelector('[data-delete-provider]').click()");
  await wait("Boolean(document.querySelector('#delProviderMask'))");
  await run("document.querySelector('#btnDelProviderConfirm').click()");
  await wait("Boolean(document.querySelector('.empty-state'))");
  assert.equal((await store.loadConfig()).ai.defaultModel, null);

  // TC-017: 批量填报解析文案与全部 12 个错误码精确按钮映射
  await run("document.querySelector('[data-page=\"batch\"]').click()");
  await wait("Boolean(document.querySelector('#pasteTab'))");
  await run("document.querySelector('#pasteTab').click()");
  await run(`(() => {
    const el = document.querySelector('#pasteInput');
    el.value = '2026-12-22 2小时 核对需求';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);

  suspendParse = true;
  await run("document.querySelector('#read').click()");
  await wait("!document.querySelector('#readProgress').hidden");
  assert.equal(await run("document.querySelector('#readStage').textContent"), 'AI 正在识别工时记录');
  suspendParse = false;
  releaseParse?.();

  const expectedButtons = [
    ['AI_UNCONFIGURED', '前往配置'],
    ['AI_CONTEXT_EXCEEDED', '检查配置'],
    ['MODEL_CONFIGURATION', '检查配置'],
    ['MODEL_KEY_MISSING', '检查配置'],
    ['MODEL_AUTH_FAILED', '检查配置'],
    ['MODEL_ENDPOINT_FAILED', '检查配置'],
    ['MODEL_UNAVAILABLE', '检查配置'],
    ['MODEL_RATE_LIMITED', '检查配置'],
    ['MODEL_TLS_FAILED', '检查配置'],
    ['MODEL_NETWORK_FAILED', '检查配置'],
    ['MODEL_TIMEOUT', '检查配置'],
    ['INVALID_EXTRACTION', null]
  ];
  for (const [code, label] of expectedButtons) {
    overrideParseError = { code, message: `测试错误 ${code}` };
    await run("document.querySelector('#read').click()");
    await wait(`!document.querySelector('#readError').hidden && document.querySelector('#readError').textContent.includes(${JSON.stringify(code)})`);
    const btnText = await run("document.querySelector('#readError button')?.textContent || null");
    assert.equal(btnText, label, `error ${code} button should be ${label}`);
    assert.equal(await run("document.querySelector('#pasteInput').value"), '2026-12-22 2小时 核对需求', '原文必须保留');
  }

  // 点击 AI_UNCONFIGURED 的「前往配置」应直达「供应商及模型」子页
  overrideParseError = { code: 'AI_UNCONFIGURED', message: '尚未设置默认 AI 模型，请先前往「链接与配置」完成配置' };
  await run("document.querySelector('#read').click()");
  await wait("document.querySelector('#readError button')?.textContent === '前往配置'");
  await run("document.querySelector('#readError button').click()");
  await wait("Boolean(document.querySelector('#settingsModelsPane:not([hidden])'))");
  assert.equal(await run("document.querySelector('[data-settings-tab=\"models\"]').classList.contains('active')"), true);

  // TC-015 回归：通过真实提交抽屉触发 AUTH 失败并点击「重新连接」按钮
  let mockAuthBatch = null;
  ipcMain.removeHandler('workbench:call');
  ipcMain.handle('workbench:call', async (_, command, payload) => {
    try {
      if (command === 'startSubmission') {
        mockAuthBatch = {
          id: 'auth-fail-batch',
          running: false,
          items: [{
            id: 'item-1',
            title: '模拟认证失败工时',
            day: '2026-12-22',
            hours: 1,
            type: '需求分析',
            task: '需求调研及分析',
            issue: 'DEMO-1',
            status: 'failed',
            code: 'AUTH',
            error: '登录认证失败，请重新连接 JIRA',
            retryable: true,
            source: '按天填报'
          }]
        };
        return { ok: true, value: mockAuthBatch };
      }
      if (command === 'getBatch') return { ok: true, value: mockAuthBatch };
      if (command === 'saveDraft') return { ok: true, value: await service.call(command, payload) };
      if (command === 'parseImport' && overrideParseError) {
        return { ok: false, error: overrideParseError.message, code: overrideParseError.code };
      }
      return { ok: true, value: await service.call(command, payload) };
    } catch (error) {
      return { ok: false, error: error.message, code: error.code, field: error.field };
    }
  });

  // 在「按天填报」预置一笔草稿并提交以打开真实提交抽屉，再切到「供应商及模型」点击真实「重新连接」按钮
  await service.call('saveDraft', {
    record: { id: 'draft-auth', title: '模拟认证失败工时', day: '2026-12-22', hours: 1, type: '需求分析', task: '需求调研及分析', issue: 'DEMO-1', source: '按天填报' }
  });
  await run("document.querySelector('[data-page=\"daily\"]').click()");
  await wait("Boolean(document.querySelector('#submit') && !document.querySelector('#submit').disabled)");
  await run("document.querySelector('#submit').click()");
  await wait("Boolean(document.querySelector('#submissionView[open]'))");
  // 先关闭/保持抽屉并切到供应商及模型（模拟用户此时正在供应商及模型子页）
  await run("document.querySelector('[data-page=\"settings\"]').click()");
  await wait("Boolean(document.querySelector('#settingsJiraPane:not([hidden])'))");
  await run("document.querySelector('[data-settings-tab=\"models\"]').click()");
  await wait("Boolean(document.querySelector('#settingsModelsPane:not([hidden])'))");
  const reconnectFound = await run(`(() => {
    const dlg = document.querySelector('#submissionView');
    const btn = [...dlg.querySelectorAll('button')].find(b => b.textContent === '重新连接');
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert.equal(reconnectFound, true, '提交抽屉必须呈现「重新连接」按钮');
  await wait("Boolean(document.querySelector('#settingsJiraPane:not([hidden]) #jiraUrl'))");
  assert.equal(await run("Boolean(document.querySelector('[data-settings-tab=\"jira\"].active'))"), true, '应切回 JIRA配置');
  assert.equal(await run("Boolean(document.querySelector('#jiraUrl'))"), true, '应进入 JIRA 编辑态');
  // 离开设置页后再从主导航正常进入「链接与配置」，必须恢复为已连接只读态（无 #jiraUrl 输入框）
  await run("document.querySelector('[data-page=\"project\"]').click()");
  await wait("Boolean(document.querySelector('#newRequirement'))");
  await run("document.querySelector('[data-page=\"settings\"]').click()");
  await wait("Boolean(document.querySelector('#settingsJiraPane:not([hidden]) .setting-panel'))");
  assert.equal(await run("Boolean(document.querySelector('#jiraUrl'))"), false, 'repairJiraConnection 必须已清零，再次进入应为只读已连接态');

  assert.deepEqual(errors, [], 'console errors: ' + errors.join('; '));

  modelServer1.server.close();
  modelServer2.server.close();
  await fs.rm(tmp, { recursive: true, force: true });
  console.log('SETTINGS_UI_PASS');
  win.destroy();
  app.quit();
}).catch(error => {
  console.error(error);
  app.exit(1);
});
