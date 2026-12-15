// 使用真正的主进程、预加载和窗口，只把数据目录切到本轮隔离副本。
const {app}=require('electron');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const [dir,phase]=process.argv.slice(2);
app.setPath('userData',dir);
app.setPath('documents',dir);
app.once('browser-window-created',(_,win)=>{
 const wc=win.webContents;
 wc.on('console-message',(msg)=>{if(msg.level==='error')console.error(msg.message,msg.lineNumber);});
 wc.once('did-finish-load',()=>check(win).catch(e=>{console.error(e);app.exit(1);}));
});
import('../app/main.js');
async function check(win){
 const wc=win.webContents;
 const run=s=>wc.executeJavaScript(s);
 const delay=ms=>new Promise(r=>setTimeout(r,ms));
 const wait=async s=>{
  for(let i=0;i<200;i++){if(await run(s))return;await delay(20);}
  throw Error(s+' '+await run("document.body.innerText.slice(-350)"));
 };
 const click=s=>run(`document.querySelector('${s}').click()`);
 const shot=async name=>{
  if(process.env.PM_CAPTURE){await delay(220);await fs.writeFile(join(dir,name+'.png'),(await wc.capturePage()).toPNG());}
 };
 // 用当前测试窗口的 Chromium 输入通道，其他套件切换前台窗口不会中断拖动。
 wc.setBackgroundThrottling(false);
 wc.debugger.attach();
 await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
 win.setContentSize(1200,750);
 assert.equal(await run("document.querySelector('.nav-item.active').dataset.page"),'project');
 await wait("!!document.querySelector('#addGroup:not(:disabled)')");
 const table="document.querySelector('.todo-table')";
 const sidebar=()=>run("[document.querySelector('.sidebar').offsetWidth,document.querySelector('#sidebarToggle').getAttribute('aria-expanded')]");
 if(phase==='expanded'){
  await wait("document.querySelectorAll('#pool th').length===3");
  assert.deepEqual(await sidebar(),[220,'true']);
  assert.deepEqual(await run("[document.querySelector('th').offsetWidth,document.querySelector('th:last-child').offsetWidth]"),[228,100]);
  // 相同字段在新项目中仍使用默认列宽。
  await click('#addGroup');
  await run("document.querySelector('#projectName').value='第二项目';document.querySelector('dialog form').requestSubmit()");
  await wait("document.querySelector('#currentGroupTitle').textContent==='第二项目'");
  await click('#newRequirement');
  await run("document.querySelector('#i-title').value='第二项';document.querySelector('dialog form').requestSubmit()");
  await wait("document.querySelectorAll('#pool th').length===8");
  assert.deepEqual(await run("[...document.querySelectorAll('th')].slice(0,2).map(h=>h.offsetWidth)"),[208,128]);
  console.log('PROJECT_UI_PASS');app.quit();return;
 }
 async function drag(selector,dx,dy=0,checkPreview){
  await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  const {x,y}=await run(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
  const send=(type,x,y,buttons)=>wc.debugger.sendCommand('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons,clickCount:1});
  await send('mouseMoved',x,y,0);
  await send('mousePressed',x,y,1);
  await send('mouseMoved',x+dx,y+dy,1);
  if(checkPreview)await checkPreview();
  await send('mouseReleased',x+dx,y+dy,0);
 }
 async function checkTodoWidths(){
  const widths=()=>run("[...document.querySelectorAll('#contentArea th')].map(h=>h.offsetWidth)");
  const before=await widths();
  assert.equal(before.length,6);
  if(phase==='reopen')assert.deepEqual(before.slice(1),[188,76,92,68,84],'重启后保留上次鼠标拖动的列宽');
  await drag('th:nth-child(2) .col-grip',100);
  before[1]+=100;
  assert.deepEqual(await widths(),before,'加宽分组不挤压其他列');
  assert.equal(await run("document.querySelectorAll('#contentArea th .col-grip').length"),6);
  await drag('th .col-grip',-12);
  before[0]-=12;
  assert.deepEqual(await widths(),before);
  await run("document.querySelector('#contentArea').scrollLeft=9999");
  assert.ok(await run("document.querySelector('#contentArea').scrollLeft>0"));
  await drag('th:last-child .col-grip',-10);
  before[5]=Math.max(78,before[5]-10);
  assert.deepEqual(await widths(),before);
  assert.deepEqual(await run("[...document.querySelectorAll('#contentArea tbody tr:first-child td')].map(c=>c.offsetWidth)"),before);
 }
 if(phase==='create'){
  assert.deepEqual(await sidebar(),[220,'true']);
  await click('#addGroup');
  await run("document.querySelector('#projectName').value='星桥';document.querySelector('dialog form').requestSubmit()");
  await wait("!!document.querySelector('#newRequirement:not([hidden])')");
  for(const [title,issue] of [['登录优化','CRM-456'],['积分调整','TEAM-7']]){
   await click('#newRequirement');
   await run(`document.querySelector('#i-title').value='${title}';document.querySelector('#i-issue').value='${issue}';
    document.querySelector('[name=end]').value='2027-03-18'; document.querySelector('#i-status').selectedIndex=1;
    document.querySelector('dialog form').requestSubmit()`);
   await wait("!document.querySelector('dialog[open]')");
  }
  await wait(`!!${table}`);
  await shot('before');
  const measure=()=>run("[document.querySelector('#pool').scrollWidth,...Array.from(document.querySelectorAll('th'),h=>h.offsetWidth)]");
  const before=await measure();
  assert.equal(before.length,9);
  await drag('th:nth-child(2) .col-grip',100);
  before[0]+=100;before[2]+=100;
  assert.deepEqual(await measure(),before);
  await run("document.querySelector('th:nth-child(2) .col-grip').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}))");
  before[0]+=8;before[2]+=8;
  assert.deepEqual(await measure(),before);
  await drag('th .col-grip',30);
  await click('#tool-group');await click('[data-field=status]');
  await click('.band-toggle');await wait("document.querySelector('tr.band+tr').hidden");
  await click('.band-toggle');await shot('list');
  await click('#tool-fields');await shot('fields');
  assert.equal(await run("document.querySelector('[data-scene=field-manage]').offsetWidth"),540);
  const top=()=>run("document.querySelector('.field-grid[data-i=\"3\"]').getBoundingClientRect().top");
  const origin=await top();
  await drag('.field-grid[data-i="3"] .field-grip',1,-140,async()=>{
   assert.ok(origin-await top()>125,'松开前整行已经跟随指针');
   await shot('drag');
  });
  await wait("document.querySelector('.field-grid[data-i=\"0\"] .managed-group-name').textContent==='状态'");
  await click('.field-grid[data-i="0"] [data-cmd=down]');
  await click('.field-grid[data-i="1"] [data-cmd=up]');
  await click('.field-grid[data-i="2"] [data-cmd=up]');
  await click('.field-grid[data-i="4"] input');
  await click('#addField');
  await run("document.querySelector('#fieldName').value='涉及平台';const type=document.querySelector('#fieldType');type.value='4';type.dispatchEvent(new Event('change'));document.querySelector('.opt input[type=text]').value='网页';document.querySelector('#fieldName').form.requestSubmit()");
  await wait("document.querySelectorAll('dialog[open]').length===1 && !document.querySelector('#fieldName')");
  assert.deepEqual(await run("[...document.querySelectorAll('.field-grid .managed-group-name')].map(n=>n.textContent)"),['状态','工单号','需求名称','优先级','计划开始日期','计划结束日期','涉及平台']);
  await click('[data-scene=field-manage] button[type=submit]');
  await wait("!document.querySelector('dialog[open]')");
  win.setContentSize(1024,720);
  await wait("innerWidth===1024 && document.querySelector('#pool').clientWidth<600");
  const pinned=()=>run(`(()=>{const p=document.querySelector('#pool'),tr=p.querySelector('tbody tr:not(.band)'),a=tr.cells[0],b=tr.cells[tr.cells.length-1];
   return [a,b,p.querySelector('th'),p.querySelector('th:last-child')].map(el=>el.getBoundingClientRect().x)})()`);
  assert.equal(await run("document.querySelector('th[data-pin=left]').innerText.trim()"),'状态');
  const left=await pinned();
  assert.deepEqual(left.slice(0,2),left.slice(2));
  const lines=()=>run(`[...document.querySelectorAll('th[data-pin]')].map(h=>{
   const s=getComputedStyle(h,'::after');
   return s.content==='none'?null:[s.width,s.backgroundImage,s.backgroundColor];
  })`);
  const line=['1px','none','rgb(232, 235, 239)'];
  assert.deepEqual(await lines(),[null,line]);
  await run("document.querySelector('#pool').scrollLeft=60");
  await wait("document.querySelector('#pool').scrollLeft>0 && document.querySelector('.more-left')");
  assert.deepEqual(await lines(),[line,line]);
  await shot('middle');
  assert.deepEqual(await pinned(),left);
  assert.deepEqual(await run("[...document.querySelectorAll('th .col-grip')].map(g=>g.tabIndex)"),[0,0,0,0,0,0,0,0]);
  await run("document.querySelector('#pool').scrollLeft=9999");
  await wait("!document.querySelector('.more-right')");
  assert.deepEqual(await lines(),[line,null]);
  assert.deepEqual(await pinned(),left);
  await shot('fixed');
  win.setContentSize(1200,750);
  await wait('innerWidth===1200');
  await click('[data-view=chart]');
  await wait("!!document.querySelector('.time-flag')");
  const unit=await run("document.querySelector('.grid-day').getBoundingClientRect().width");
  await drag('.time-flag',-Math.round(unit*4));
  await wait("!!document.querySelector('.task-bar')");
  await drag('.task-bar',Math.round(unit*2));
  await wait("document.querySelector('.task-bar').title.includes('03-20')");
  await shot('chart');
  await click('[data-task]');
  await wait("document.querySelector('[data-task]').textContent==='查看待办'");
  await click('#sidebarToggle');
 }else{
  await wait("!!document.querySelector('[data-task]')");
  // 上次名称列和工单号换过顺序，按字段 ID 恢复，不能把宽度套到之前的列号。
  assert.deepEqual(await run("[...document.querySelectorAll('th')].slice(0,3).map(h=>h.offsetWidth)"),[104,236,238]);
  assert.deepEqual(await sidebar(),[68,'false']);
  await shot('compact');
  await click('#sidebarToggle');
  await wait("document.querySelector('#pool').clientWidth===736");
  const p=JSON.parse(await fs.readFile(join(dir,'projects.json'))).projects[0];
  assert.equal(p.fields.length,7);
  assert.equal(p.fields[0].id,'status');assert.equal(p.fields[4].hidden,true);
  assert.deepEqual([p.rows[0].start,p.rows[0].end],['2027-03-16','2027-03-20']);
  await click('#tool-fields');
  await click('.field-grid[data-i="0"] input');
  await click('[data-scene=field-manage] button[type=submit]');
  await wait("document.querySelector('th[data-pin=left]').innerText.trim()==='工单号'");
  // 仅三列时，待办状态后面的空白吸收调宽余量。
  await click('#tool-fields');
  await run("document.querySelectorAll('.field-grid input:checked:enabled').forEach(input=>input.click())");
  await click('[data-scene=field-manage] button[type=submit]');
  await wait("document.querySelectorAll('#pool th').length===3");
  const sizes=()=>run("[...document.querySelectorAll('#pool th')].map(h=>h.offsetWidth)");
  const [name,task,action]=await sizes();
  await drag('th .col-grip',-10);
  assert.deepEqual(await sizes(),[name-10,task+10,action]);
  await drag('th:last-child .col-grip',-8);
  assert.deepEqual(await sizes(),[name-10,task+2,action+8]);
 }
 await click('[data-task]');
 await wait("document.querySelector('#detailPanel')?.innerText.includes('CRM-456')");
 await click('#closeDrawer');await checkTodoWidths();await shot('todo');
 console.log('PROJECT_UI_PASS');app.quit();
}
