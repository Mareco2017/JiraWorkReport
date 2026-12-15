import {packager} from '@electron/packager';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {basename,dirname,resolve} from 'node:path';
import {rm} from 'node:fs/promises';

const platform=process.argv[2],arch=process.argv[3];
if(!['darwin','win32'].includes(platform))throw Error('请选择 darwin 或 win32');
const paths=await packager({
 electronZipDir:process.argv[4],dir:'.',name:'PM工作台',appBundleId:'com.electron.jira',platform,arch,out:'dist',overwrite:true,asar:true,
 // Finder and Windows require their native multi-size icon containers, derived from the same approved wordmark.
 icon:resolve('assets/branding',platform==='darwin'?'app-icon.icns':'app-icon.ico'),
 // 本机配置及两份个人文件始终留在数据目录。
 ignore:[/(?:^|\/)(?:personal-todos\.json|projects\.json|credentials|workspaces|settings\.json|\.env)(?:\/|$)/,/^\/docs(?:\/|$)/,/^\/tests(?:\/|$)/,/^\/dist(?:\/|$)/,/^\/scripts(?:\/|$)/,/^\/app\/site-defaults\.local\.json$/]
});
for(const folder of paths){
 console.log(folder);
 // 两个平台均附带 ZIP；Windows 压缩包必须标记 UTF-8，否则系统解压会乱码。
 const archive=resolve(folder+'.zip');
 await rm(archive,{force:true});
 if(process.platform==='darwin'){
  if(platform==='win32'){
   await promisify(execFile)('/usr/bin/bsdtar',['--format','zip','--options','zip:hdrcharset=UTF-8','-cf',archive,basename(folder)],{cwd:dirname(folder)});
  }else{
   // 更名和替换资源会影响 Electron 原签名。公开包在压缩前做临时签名，不依赖个人证书。
   const app=resolve(folder,'PM工作台.app');
   await promisify(execFile)('codesign',['--force','--deep','--sign','-',app]);
   await promisify(execFile)('codesign',['--verify','--deep','--strict',app]);
   await promisify(execFile)('ditto',['-c','-k','--keepParent',folder,archive]);
  }
 }else if(process.platform==='win32'){
  const escaped=value=>"'"+value.replaceAll("'","''")+"'";
  await promisify(execFile)('powershell.exe',['-NoProfile','-Command','Compress-Archive -LiteralPath '+escaped(folder)+' -DestinationPath '+escaped(archive)]);
 }else{
  await promisify(execFile)('zip',['-qr',archive,basename(folder)],{cwd:dirname(folder)});
 }
 console.log(archive);
}
