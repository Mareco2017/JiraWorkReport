import {app,BrowserWindow,ipcMain,dialog,shell,safeStorage,screen} from 'electron';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {access,writeFile} from 'node:fs/promises';
import {Store} from './store.js';
import {PlannerStore} from './planner.js';
import {AssistantStore} from './assistant.js';
import {Secrets} from './secrets.js';
import {WeekNotes} from './week-notes.js';
import {JiraClient} from './jira.js';
import {SubmissionService} from './submission.js';
import {AgentService} from './agent.js';
import {WorkbenchService} from './service.js';
import {discoverRuntimes} from './runtimes.js';
import {resolveDestination} from './destination.js';
import {createWindowDock,sanitizeBounds,PANEL} from './window-dock.js';

const directory=dirname(fileURLToPath(import.meta.url));
let window,dock,panelWindow;

/**
 * 贴边收起后露在屏幕边缘的细条：无边框、置顶、不吃鼠标（悬停由贴边逻辑轮询光标判断）。
 * 系统对窗口有最小尺寸（实测约 48px），所以窗口按「至少 48px 厚」建，再往屏幕外挂一截，
 * 真正露出来的只有 rect 给的 14px。
 */
const EDGE_THICK = 54; // 系统对无边框窗口的最小厚度约 54px
let panelEdge = '';
function ensurePanel(){
  if(panelWindow&&!panelWindow.isDestroyed()) return panelWindow;
  panelWindow=new BrowserWindow({
    width:EDGE_THICK,height:240,show:false,frame:false,transparent:true,backgroundColor:'#00000000',
    resizable:false,movable:false,minimizable:false,maximizable:false,fullscreenable:false,
    skipTaskbar:true,focusable:false,hasShadow:false,alwaysOnTop:true,
    webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true}
  });
  panelWindow.setIgnoreMouseEvents(true);
  return panelWindow;
}
/**
 * 细条窗口完全留在屏幕内（跨屏时挂到屏幕外会露到隔壁显示器上），
 * 背景透明，只把 rect 那一侧 14px 画出来。
 */
function panelFrame(rect,edge){
  const thick=Math.max(edge==='left'||edge==='right'?rect.width:rect.height,EDGE_THICK);
  if(edge==='left'||edge==='right') return {x:edge==='right'?rect.x+rect.width-thick:rect.x,y:rect.y,width:thick,height:rect.height};
  return {x:rect.x,y:edge==='bottom'?rect.y+rect.height-thick:rect.y,width:rect.width,height:thick};
}
function showPanel(rect,edge){
  try{
    const strip=ensurePanel();
    const loadEdge=()=>strip.loadFile(join(directory,'ui/handle.html'),{query:{edge:String(edge)}});
    if(panelEdge!==edge){panelEdge=edge;loadEdge();}
    else if(!strip.webContents.getURL()) loadEdge();
    strip.setBounds(panelFrame(rect,edge),false);
    strip.setAlwaysOnTop(true,'floating');
    const reveal=()=>{if(strip.isDestroyed())return;strip.showInactive();if(!strip.isVisible())strip.show();};
    if(strip.webContents.isLoading()) strip.webContents.once('did-finish-load',reveal); else reveal();
    return true;
  }catch{return false;}
}
function hidePanel(){
  if(panelWindow&&!panelWindow.isDestroyed()) panelWindow.hide();
}
app.whenReady().then(async()=>{
// 数据目录跟着 package.json 的 name 走（%APPDATA%\jira-workbench），改名会影响已存数据，这里保持不动。
const dataRoot=app.getPath('userData');
const store=new Store(dataRoot);
const planner=new PlannerStore(dataRoot);
const assistant=new AssistantStore(dataRoot);
const config=await store.loadConfig();
if(!config.notesDirectory){
  const folder=join(app.getPath('documents'),'知识库','职行力',new Date().getFullYear()+'工作安排');
  try{await access(folder);config.notesDirectory=folder;await store.saveConfig(config);}catch{}
}
const secrets=new Secrets(join(dataRoot,'credentials'),safeStorage);
const agent=new AgentService({secrets});
const service=new WorkbenchService({
  store,secrets,agent,planner,assistant,
  discoverRuntimes:()=>discoverRuntimes({home:app.getPath('home')}),
  // ADR-008 已核实的单位模型网关；其余自定义站点只能用虚构事项测试连接。
  trustedModelOrigins:['https://sm-wenwen.exexm.com'],
  // 默认档的 CLI 也能核验：读它真实的 config.toml / OPENAI_BASE_URL，判断数据实际发往哪个服务。
  resolveDestination: config=>resolveDestination({engine:config.engine,env:process.env,home:app.getPath('home')}),
  createJira: config=>new JiraClient(config),
  createSubmission: jira=>new SubmissionService({store,jira,onUpdate:batch=>window?.webContents.send('workbench:update',batch)}),
  notesFactory: directory=>new WeekNotes({directory}),
  chooseDirectory: async()=>{
    const selected=await dialog.showOpenDialog(window,{properties:['openDirectory']});
    return selected.canceled ? null : selected.filePaths[0];
  },
  chooseExecutable: async()=>{
    const selected=await dialog.showOpenDialog(window,{properties:['openFile']});
    return selected.canceled ? null : selected.filePaths[0];
  },
  openExternal: url=>shell.openExternal(url),
  // 事项/需求池的备份导出：由主进程弹保存框并写文件，页面拿不到文件系统能力。
  writeExport: async(name,content)=>{
    const selected=await dialog.showSaveDialog(window,{defaultPath:join(app.getPath('documents'),name),filters:[{name:'JSON',extensions:['json']}]});
    if(selected.canceled || !selected.filePath) return {saved:false};
    await writeFile(selected.filePath,content,{encoding:'utf8'});
    return {saved:true,path:selected.filePath};
  }
});
async function createWindow(){
const areas=screen.getAllDisplays().map(display=>display.workArea);
const bounds=sanitizeBounds(config.windowBounds,areas,{width:1250,height:750});
window=new BrowserWindow({...bounds,minWidth:1024,minHeight:720,title:'PM工作台',backgroundColor:'#fff',webPreferences:{preload:join(directory,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
window.webContents.on('will-navigate',event=>event.preventDefault());
dock=createWindowDock({win:window,screen,config,persist:()=>store.saveConfig(config),panel:{show:showPanel,hide:hidePanel}});
dock.attach();
// 主窗口关掉时顺手销毁细条窗口，否则 window-all-closed 永远不会触发。
window.on('closed',()=>{if(panelWindow&&!panelWindow.isDestroyed())panelWindow.destroy();panelWindow=null;});
await window.loadFile(join(directory,'ui/index.html'));
}
app.on('activate',()=>{if(!window || window.isDestroyed())createWindow();else window.show();});
// 窗口贴边与置顶：不落到 Service 里，避免业务层拿到 BrowserWindow。
const windowCommands={
  windowState:()=>dock?dock.state():null,
  toggleWindowPin:()=>dock?dock.togglePin():null,
  dockWindow:()=>dock?dock.dockNow():null,
  undockWindow:()=>dock?dock.undock():null,
  expandWindow:()=>dock?dock.expand():null,
};
ipcMain.handle('workbench:call',async(event,command,payload)=>{
  if(event.sender!==window.webContents || event.senderFrame!==window.webContents.mainFrame) throw new Error('不支持的页面来源');
  try{
    if(Object.hasOwn(windowCommands,command)) return {ok:true,value:windowCommands[command]()};
    return {ok:true,value:await service.call(command,payload)};
  }
  catch(error){return {ok:false,error:error.message,code:error.code,field:error.field};}
});
await createWindow();
});
app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});

