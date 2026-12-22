import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,copyFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadSiteDefaults} from '../app/site-defaults.js';

// 每例使用隔离目录，避免测试读取开发电脑的私有部署配置。
async function fixture(t) {
  const directory=await mkdtemp(join(tmpdir(),'jira-site-defaults-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  await copyFile(new URL('../app/site-defaults.example.json',import.meta.url),join(directory,'site-defaults.example.json'));
  return directory;
}

test('fresh checkout uses the public example without trustedModelOrigins',async t=>{
  const settings=await loadSiteDefaults(await fixture(t));
  assert.equal(settings.projectKey,'DEMO');
  assert.equal('trustedModelOrigins' in settings,false);
  assert.equal(settings.notesRelativeDirectory,'');
});

test('private deployment settings without trustedModelOrigins load cleanly',async t=>{
  const directory=await fixture(t);
  await writeFile(join(directory,'site-defaults.local.json'),JSON.stringify({projectKey:'TEAM',notesRelativeDirectory:'知识库/工作笔记'}));
  assert.deepEqual(await loadSiteDefaults(directory),{projectKey:'TEAM',notesRelativeDirectory:'知识库/工作笔记'});
});

test('legacy private deployment settings with trustedModelOrigins are tolerated and ignored',async t=>{
  const directory=await fixture(t);
  const settings={projectKey:'TEAM',trustedModelOrigins:['https://old.corp.test'],notesRelativeDirectory:'知识库/工作笔记'};
  await writeFile(join(directory,'site-defaults.local.json'),JSON.stringify(settings));
  assert.deepEqual(await loadSiteDefaults(directory),{projectKey:'TEAM',notesRelativeDirectory:'知识库/工作笔记'});
});

test('damaged private settings fail instead of silently switching the workspace to the example',async t=>{
  const directory=await fixture(t);
  await writeFile(join(directory,'site-defaults.local.json'),'{broken');
  await assert.rejects(loadSiteDefaults(directory),SyntaxError);
});

test('deployment settings reject invalid projectKey or escaping notesRelativeDirectory',async t=>{
  const directory=await fixture(t);
  await writeFile(join(directory,'site-defaults.local.json'),JSON.stringify({projectKey:'bad-key',notesRelativeDirectory:''}));
  await assert.rejects(loadSiteDefaults(directory),/站点配置格式/);
  await writeFile(join(directory,'site-defaults.local.json'),JSON.stringify({projectKey:'TEAM',notesRelativeDirectory:'../escape'}));
  await assert.rejects(loadSiteDefaults(directory),/站点配置格式/);
});
