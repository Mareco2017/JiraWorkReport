import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import electron from 'electron';

// 真实 Electron 渲染层 + preload IPC + 主进程 WorkbenchService + 本地受控 HTTP 模型服务端全链路验证。
test('settings sub-sidebar, provider CRUD, picker merge, custom controls, routing, and batch error mapping', { timeout: 60000 }, async () => {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, ['tests/settings-ui-host.cjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  const timer = setTimeout(() => child.kill(), 55000);
  try {
    const code = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', resolve);
    });
    assert.equal(code, 0, output);
    assert.match(output, /SETTINGS_UI_PASS/);
  } finally {
    clearTimeout(timer);
    child.kill();
  }
});
