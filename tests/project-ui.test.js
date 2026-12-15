import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm,cp,mkdir,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import electron from 'electron';

// 独立进程复用同一隔离目录，分别核对收起、展开和列宽重启后的效果。
test('project UI saves through real IPC and reopens the same local file', {timeout:60000},async()=>{
 const directory=await mkdtemp(join(tmpdir(),'pm-project-ui-'));
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 try{
  // 真实入口只加载公开示例设置，测试目录与本机部署信息分开。
  await cp('app',join(directory,'app'),{recursive:true,filter:path=>!path.endsWith('site-defaults.local.json')});
  await cp('package.json',join(directory,'package.json'));
  await mkdir(join(directory,'tests'));
  await cp('tests/project-ui-host.cjs',join(directory,'tests/project-ui-host.cjs'));
  await symlink(resolve('node_modules'),join(directory,'node_modules'),'junction');
  for(const phase of ['create','reopen','expanded']){
  const child=spawn(electron,[join(directory,'tests/project-ui-host.cjs'),directory,phase],{env,stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',chunk=>output+=chunk);child.stderr.on('data',chunk=>output+=chunk);
  const timer=setTimeout(()=>child.kill(),25000);
  try{const code=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',resolve);});assert.equal(code,0,output);assert.match(output,/PROJECT_UI_PASS/);}finally{clearTimeout(timer);child.kill();}
 }}finally{await rm(directory,{recursive:true,force:true});}
});
