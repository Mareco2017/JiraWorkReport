import test from 'node:test';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

test('TC-051/052 显示名与发布目录统一，内部身份和私有文件排除不变', async()=>{
 const [pkg,script,ci]=await Promise.all(['package.json','scripts/package.mjs','.github/workflows/release.yml'].map(f=>readFile(f,'utf8')));
 assert.equal(JSON.parse(pkg).name,'jira-workbench');
 assert.ok(script.includes("name:'PM工作台'"));
 assert.ok(script.includes("appBundleId:'com.electron.jira'"));
 for(const token of ['PMWorkbench-v','PM工作台.app','PM工作台.exe','projects','personal-todos','site-defaults.local.json'])assert.ok(ci.includes(token),token);
 assert.doesNotMatch(ci,/JIRAWorkReport|JIRA工时填报/);
});
