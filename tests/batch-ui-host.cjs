/* 实际 renderer/preload 的隔离 UI 测试；仅替换主进程动作，不访问模型或 JIRA。 */
const {app,BrowserWindow,ipcMain}=require('electron');
const path=require('node:path');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
app.whenReady().then(async()=>{
 const record={id:'r1',title:'梳理需求',day:'2026-11-09',hours:2,type:'需求分析',task:'需求调研及分析',issue:'DEMO-100' ,source:'批量填报',importSourceId:'file-key'};
 const state={drafts:[],history:[],batches:[],settings:{},bindings:{}};
 const commands=[];let parseFailure=false,registered=false,legacyInitial=false,suspendParse=false,releaseParse=null;const recoveryBatches=new Map();let resubmission=0,failNextBatch=false;
 ipcMain.handle('workbench:call',async(_,name,payload)=>{
  commands.push({name,payload});let value;
  if(name==='initialize')value={config:{notesDirectory:'/fictional/documents',commonTypes:[]},state,today:'2026-11-10',runtimes:{}};
  else if(name==='listDocuments')value={files:[{id:'work.md',name:'work.md',extension:'.md',modifiedAt:'2026-11-10T00:00:00Z'}]};
  else if(name==='readDocument')value={source:{id:'file-key',kind:'file',name:'work.md',contentHash:'hash1',fileName:'work.md'},content:'2026-11-09 花2小时梳理需求'};
  else if(name==='parseImport'){
   if(suspendParse)await new Promise(resolve=>{releaseParse=resolve;});
   if(parseFailure)return {ok:false,error:'Agent 识别超时，当前内容已保留，请重试。',code:'CLI_TIMEOUT'};
   const paste=payload.kind==='paste';
   const source={id:paste?'paste-key':'file-key',kind:payload.kind,name:paste?'手动粘贴内容':'work.md',contentHash:paste?'hash2':'hash1'};
   if(registered)return {ok:true,value:{source,records:[],outcome:'registered',batchId:'original-batch'}};
   const rows=[legacyInitial?{...record,id:createHash('sha256').update('work.md\n4\n2h 梳理需求').digest('hex').slice(0,24),importSourceId:undefined,sourceFile:'work.md'}:{...record,id:paste?'p1':'r1',importSourceId:source.id}];state.drafts=rows;value={source,records:rows,outcome:'extracted'};
  }else if(name==='getBatch')value=recoveryBatches.get(payload.id)||{id:'original-batch',running:false,items:[{...record,id:'p1',importSourceId:'paste-key',status:'success',worklogId:'fixture-existing'}]};
  else if(name==='retry')value=recoveryBatches.get(payload.batchId);
  else if(name==='returnToDrafts'){const batch=recoveryBatches.get(payload.batchId);batch.returnedToDrafts=true;state.drafts=batch.items.map(item=>({...item}));value=state;}
  else if(name==='startSubmission'){
  if(failNextBatch){failNextBatch=false;value={id:'failed-batch',running:false,items:payload.records.map(item=>({...item,status:'failed',error:'模拟上传失败',retryable:true,batchId:'failed-batch'}))};}
  else value={id:'resubmitted-'+(++resubmission),running:false,items:payload.records.map(item=>({...item,status:'success',worklogId:'recovered-worklog'}))};recoveryBatches.set(value.id,value);state.batches.push(value);}
  else if(name==='saveDraft'){const index=state.drafts.findIndex(row=>row.id===payload.record.id);if(index>=0)state.drafts[index]=payload.record;value=state;}
  // 批量行的工单候选与详情：只服务“工单输入控件”的回归，返回虚构工单。
  else if(name==='searchIssues')value={issues:String(payload.query).includes('候选')?[{id:'9',key:'DEMO-900',title:'候选需求单',project:'DEMO',typeId:'10001',subtasks:[]}]:[]};
  else if(name==='listOwnSubtasks')value=[];
  else if(name==='getIssue')value={id:'9',key:payload.key,title:'候选需求单',project:'DEMO',typeId:'10001',subtasks:[]};
  else return {ok:false,error:'unexpected '+name};
  return {ok:true,value};
 });
 const window=new BrowserWindow({show:false,width:1250,height:750,webPreferences:{preload:path.resolve('app/preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
 const errors=[];window.webContents.on('console-message',event=>{if(event.level==='error')errors.push(event.message);});
 await window.loadFile(path.resolve('app/ui/index.html'));
 const run=async code=>{try{return await window.webContents.executeJavaScript(code);}catch(e){throw new Error('RUN FAILED: '+code+' :: '+e.message);}};
 const wait=async code=>{for(let n=0;n<100;n++){if(await run(code))return;await new Promise(r=>setTimeout(r,30));}throw Error('UI wait failed: '+code);};
 await wait("Boolean(document.querySelector('[data-page=project].active'))");await run("document.querySelector('[data-page=daily]').click()");await wait("Boolean(document.querySelector('[data-open-batch]'))");
 await run("document.querySelector('[data-page=batch]').click()");
 await wait("Boolean(document.querySelector('#localTab'))");
 await run("document.querySelector('#localTab').click()");
 assert.equal(await run("document.querySelector('#read').disabled"),true);
 await wait("Boolean(document.querySelector('.week-file'))");
 await run("document.querySelector('.week-file').click()");
 await wait("document.querySelector('#previewBody').textContent.includes('花2小时')");
 parseFailure=true;
 await run("document.querySelector('#read').click()");
 await wait("!document.querySelector('#readError').hidden");
 assert.match(await run("document.querySelector('#readError').textContent"),/超时/);
 assert.match(await run("document.querySelector('#previewBody').textContent"),/花2小时/);
 assert.equal(await run("document.querySelector('#confirmPanel').hidden"),true);
 parseFailure=false;
 await run("document.querySelector('#read').click()");
 await wait("!document.querySelector('#confirmPanel').hidden");
 await run("var h=document.querySelector('[data-field=hours]');h.value='';h.dispatchEvent(new Event('change'));");
 await wait("document.querySelector('[data-field=hours]').classList.contains('missing')");
 assert.equal(await run("document.querySelector('[data-field=hours]').classList.contains('invalid')"),false);
 assert.equal(await run("getComputedStyle(document.querySelector('[data-field=hours]')).backgroundColor"),'rgb(255, 248, 236)');
 await run("var h=document.querySelector('[data-field=hours]');h.value='0.3';h.dispatchEvent(new Event('change'));");
 await wait("document.querySelector('[data-field=hours]').nextElementSibling?.textContent.includes('0.25的倍数')");
 assert.equal(await run("document.querySelector('[data-field=hours]').classList.contains('invalid')"),true);
 assert.equal(await run("document.querySelector('[data-field=hours]').classList.contains('missing')"),false);
 assert.equal(await run("getComputedStyle(document.querySelector('[data-field=hours]')).borderTopColor"),'rgb(198, 120, 102)');
 assert.equal(await run("getComputedStyle(document.querySelector('[data-field=hours]')).backgroundColor"),'rgb(255, 255, 255)');
 assert.match(await run("document.querySelector('[data-field=hours]').nextElementSibling.textContent"),/0\.25的倍数/);
 await run("document.querySelector('#nextReview').click()");
 assert.equal(await run("document.querySelector('#submit').disabled"),true);
 await run("document.querySelector('#editAgain').click();var h=document.querySelector('[data-field=hours]');h.value='2';h.dispatchEvent(new Event('change'));");
 await wait("!document.querySelector('[data-field=hours]').classList.contains('missing')");
 await run("var type=document.querySelector('[data-field=type]');type.value='';type.dispatchEvent(new Event('change'));");
 await wait("document.querySelector('[data-field=type]').classList.contains('missing')");
 assert.equal(await run("document.querySelector('[data-field=task]').value"),'');
 await run("var type=document.querySelector('[data-field=type]');type.value='需求分析';type.dispatchEvent(new Event('change'));");
 await wait("!document.querySelector('[data-field=type]').classList.contains('missing')");
 await run("const t=document.querySelector('[data-field=title]');t.value='';t.dispatchEvent(new Event('change'));");
 await run("document.querySelector('#back').click();document.querySelector('.week-file').click()");
 await wait("document.querySelector('#previewBody').textContent.includes('花2小时')");
 await run("document.querySelector('#read').click()");
 await wait("!document.querySelector('#confirmPanel').hidden");
 assert.equal(await run("document.querySelector('[data-field=title]').value"),'');
 assert.equal(await run("document.querySelector('[data-field=title]').classList.contains('missing')"),true);
 assert.equal(commands.filter(c=>c.name==='saveDraft'&&c.payload.record.title==='').length,0);
 await run("document.querySelector('button[data-day]').click()");
 assert.equal(await run("Boolean(document.querySelector('.row-calendar'))"),true,JSON.stringify({errors,toast:await run("document.querySelector('#toast').textContent")}));
 await run("document.querySelector('.row-calendar [data-prev]').click()");
 assert.match(await run("document.querySelector('.row-calendar .calendar-nav strong').textContent"),/10月/);
 await run("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
 assert.equal(await run("Boolean(document.querySelector('.row-calendar'))"),false);
 await run("document.querySelector('#back').click();document.querySelector('#pasteTab').click()");
 assert.equal(await run("document.querySelector('#read').disabled"),true);
 await run("const p=document.querySelector('#pasteInput');p.value='手动内容';p.dispatchEvent(new Event('input'));document.querySelector('#read').click()");
 await wait("!document.querySelector('#confirmPanel').hidden");
 assert.equal(commands.filter(c=>c.name==='parseImport').at(-1).payload.content,'手动内容');
 assert.equal(commands.some(c=>['listNotes','readNote','parseNote','suggest'].includes(c.name)),false);
 assert.equal(await run("document.querySelector('[data-field=task]').value"),'需求调研及分析','默认预填子任务名称');
 await run("var taskField=document.querySelector('[data-field=task]');taskField.value='自定义子任务';taskField.dispatchEvent(new Event('change'))");
 for(let n=0;n<60&&!state.drafts.some(row=>row.task==='自定义子任务'&&row.taskSource==='manual');n++)await new Promise(resolve=>setTimeout(resolve,50));
 assert.ok(state.drafts.some(row=>row.task==='自定义子任务'&&row.taskSource==='manual'),'手动任务名应写入草稿');
 await run("var typeField=document.querySelector('[data-field=type]');typeField.value='项目管理';typeField.dispatchEvent(new Event('change'))");
 await new Promise(resolve=>setTimeout(resolve,120));
 assert.equal(await run("document.querySelector('[data-field=task]').value"),'自定义子任务','切换类型应保留手动任务名');
 await run("typeField.value='需求分析';typeField.dispatchEvent(new Event('change'))");
 registered=true;
 await run("document.querySelector('#back').click();document.querySelector('#read').click()");
 await wait("!document.querySelector('#readError').hidden");
 assert.match(await run("document.querySelector('#readError').textContent"),/已全部登记/);
 assert.equal(await run("[...document.querySelectorAll('#choosePanel button')].some(button=>button.textContent==='查看本次提交'&&button.getBoundingClientRect().height>0)"),true);
 await run("[...document.querySelectorAll('#choosePanel button')].find(button=>button.textContent==='查看本次提交').click()");
 await wait("document.querySelector('#submissionView').open");
 assert.match(await run("document.querySelector('#submissionView').textContent"),/fixture-existing/);
 assert.equal(commands.some(command=>command.name==='startSubmission'),false);
 assert.ok(commands.filter(command=>command.name==='getBatch'&&command.payload.id==='original-batch').length>=2);
 await run("document.querySelector('#submissionView .result-close').click()");
 // 旧ID草稿首次导入没有旧批次，新返回批次仍须挂到本次确切来源，而非从记录文件名推定。
 registered=false;legacyInitial=true;
 await run("document.querySelector('#localTab').click();document.querySelector('.week-file').click()");
 await wait("document.querySelector('#previewBody').textContent.includes('花2小时')");
 await run("document.querySelector('#read').click()");
 await wait("!document.querySelector('#confirmPanel').hidden");
 await run("document.querySelector('#nextReview').click();document.querySelector('#submit').click()");
 await wait("document.querySelector('#submissionView').open");
 await run("document.querySelector('#submissionView .result-close').click();document.querySelector('[data-page=history]').click()");
 await wait("Boolean(document.querySelector('#recordList'))");
 await run("document.querySelector('[data-page=batch]').click()");
 await wait("Boolean(document.querySelector('#reviewPanel'))&&!document.querySelector('#reviewPanel').hidden");
 assert.equal(await run("document.querySelector('#submit').textContent"),'查看本次提交','legacy ID first import keeps the newly created batch at exact request source');
 const submittedLegacy=commands.filter(command=>command.name==='startSubmission').at(-1).payload.records[0];
 assert.equal(submittedLegacy.importSourceId,undefined);assert.equal(submittedLegacy.sourceFile,'work.md');
 legacyInitial=false;
 for(const [caseName,metadata] of [
  ['legacy',{importSourceId:undefined,sourceFile:'11月第1周.md'}],
  ['new-file',{importSourceId:'recovered-file',sourceKind:'file',sourceName:'恢复文档.md',sourceHash:'recovered-hash',sourceFile:'恢复文档.md'}],
  ['new-paste',{importSourceId:'recovered-paste',sourceKind:'paste',sourceName:'手动粘贴内容',sourceHash:'recovered-paste-hash'}]
 ]){
  const failed={...record,...metadata,id:caseName+'-row',status:'failed',error:'待修正后提交',batchId:caseName+'-batch',retryable:true};
  const original={id:failed.batchId,running:false,items:[failed]};recoveryBatches.set(original.id,original);state.history=[failed];state.batches.push(original);
  await run("document.querySelector('[data-page=history]').click()");
  await wait("Boolean(document.querySelector('[data-record-open]'))");
  await run("document.querySelector('[data-record-open]').click()");
  await wait("document.querySelector('#submissionView').open");
  await run("document.querySelector('#submissionView [data-return]').click()");
  await wait("Boolean(document.querySelector('#confirmPanel'))&&!document.querySelector('#confirmPanel').hidden");
  assert.equal(await run("document.querySelector('#sourceName').textContent"),metadata.sourceName||metadata.sourceFile);
  await run("document.querySelector('#back').click()");
  assert.equal(await run("document.querySelector('#read').disabled"),true,caseName+' must not parse another source preview');
  assert.equal(await run("document.querySelector('#previewBody').textContent.includes('花2小时')"),false);
  assert.equal(await run("document.querySelector('#pasteInput').value"),'');
  assert.equal(await run("document.querySelector('#pasteSource').hidden"),metadata.sourceKind!=='paste');
  await run("document.querySelector('#step2').click()");
  await run("document.querySelector('#nextReview').click();document.querySelector('#submit').click()");
  await wait("document.querySelector('#submissionView').open");
  assert.match(await run("document.querySelector('#submissionView').textContent"),/recovered-worklog/);
  await run("document.querySelector('#submissionView .result-close').click()");
  assert.equal(await run("document.querySelector('#submit').textContent"),'查看本次提交',caseName);
  assert.equal(commands.filter(command=>command.name==='startSubmission').at(-1).payload.records[0].importSourceId,metadata.importSourceId,caseName);
 }
 // 正常导航离开不会取消识别；后台结束后，缓存批量页必须恢复真实成功或失败状态。
 for(const outcome of ['success','failure']){
  parseFailure=outcome==='failure';suspendParse=true;releaseParse=null;const existingDrafts=structuredClone(state.drafts);
  await run("document.querySelector('#step1').click();document.querySelector('#localTab').click();document.querySelector('.week-file').click()");
  await wait("document.querySelector('#previewBody').textContent.includes('花2小时')");
  await run("document.querySelector('#read').click()");
  await wait("!document.querySelector('#readProgress').hidden");
  for(let n=0;!releaseParse&&n<100;n++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.ok(releaseParse);
  await run("document.querySelector('[data-page=history]').click()");
  await wait("Boolean(document.querySelector('#recordList'))");
  releaseParse();suspendParse=false;
  await new Promise(resolve=>setTimeout(resolve,150));
  await run("document.querySelector('[data-page=batch]').click()");
  await wait("Boolean(document.querySelector('#read'))");
  assert.equal(await run("document.querySelector('#read').hidden"),false,outcome+' completed background parse must restore button');
  assert.equal(await run("document.querySelector('#readProgress').hidden"),true,outcome+' completed background parse must clear spinner');
  assert.match(await run("document.querySelector('#previewBody').textContent"),/花2小时/);
  if(outcome==='success')assert.equal(await run("document.querySelector('#confirmPanel').hidden"),false);
  else {assert.deepEqual(state.drafts,existingDrafts);assert.equal(await run("document.querySelector('#choosePanel').hidden"),false);assert.match(await run("document.querySelector('#readError').textContent"),/超时/);assert.equal(await run("document.querySelector('#read').disabled"),false);}
 }
 // 上传失败并返回填报后，按钮应回到“确认提交”，再次确认生成新批次
 await run("document.querySelector('[data-page=batch]').click()");
 await wait("Boolean(document.querySelector('#step1'))");
 await run("document.querySelector('#step1').click();document.querySelector('#localTab').click()");
 await wait("Boolean(document.querySelector('.week-file'))");
 await run("document.querySelector('.week-file').click()");
 await wait("document.querySelector('#previewBody').textContent.includes('花2小时')");
 parseFailure=false;registered=false;
 await run("document.querySelector('#read').click()");
 await wait("!document.querySelector('#confirmPanel').hidden");
 await wait("Boolean(document.querySelector('[data-field=title]'))");
 const titleResult=await run("(()=>{try{const t=document.querySelector('[data-field=title]');t.value='失败重提';t.dispatchEvent(new Event('change'));return 'ok'}catch(e){return e.name+': '+e.message}})()");
 assert.equal(titleResult,'ok','编辑标题:'+titleResult);
 failNextBatch=true;
 await run("document.querySelector('#nextReview').click();document.querySelector('#submit').click()");
 await wait("document.querySelector('#submissionView').open");
 assert.match(await run("document.querySelector('#submissionView').textContent"),/失败/,'模拟失败结果');
 await run("document.querySelector('[data-return]').click()");
 await wait("!document.querySelector('#confirmPanel').hidden");
 assert.equal(await run("document.querySelector('#step2').classList.contains('active')"),true,'失败应回到第 2 步');
 assert.ok(await run("document.querySelectorAll('#editRows tr.returned-failed').length>0"),'失败行应高亮');
 assert.equal(await run("document.activeElement&&document.activeElement.dataset.field"),'title','焦点应落在第一条失败行');
 assert.equal(await run("document.querySelector('#submit').textContent"),'确认提交','返回填报后应恢复为确认提交');
 const submitsBefore=commands.filter(c=>c.name==='startSubmission').length;
 await run("document.querySelector('#nextReview').click();document.querySelector('#submit').click()");
 await wait("document.querySelector('#submissionView').open");
 assert.ok(commands.filter(c=>c.name==='startSubmission').length>submitsBefore,'再次确认应发起新批次');
 assert.equal(commands.filter(c=>c.name==='startSubmission').at(-1).payload.records[0].title,'失败重提');
 // 全部成功时点“返回填报”回到第 1 步
 await run("document.querySelector('#submissionView [data-return]').click()");
 await wait("document.querySelector('#step1')&&document.querySelector('#step1').classList.contains('active')");
 assert.equal(await run("document.querySelector('[data-page=batch]').classList.contains('active')"),true);
 assert.equal(await run("document.querySelector('#toast').textContent.includes('is not defined')"),false,'成功返回不应弹出脚本错误');
 assert.equal(await run("document.querySelector('#confirmPanel').hidden"),true,'成功后应回到首页');
 assert.equal(await run("document.querySelector('#choosePanel').hidden"),false);

 // 工单输入控件（批量行）：候选浮层挂在 body、选中后写回工单号并保存草稿。
 await run("document.querySelector('.week-file')?.click()");
 await wait("!document.querySelector('#read').disabled");
 await run("document.querySelector('#read').click()");
 await wait("!document.querySelector('#confirmPanel').hidden");
 await wait("Boolean(document.querySelector('[data-issue]'))");
 const issueField="document.querySelector('[data-issue]')";
 await run(`(()=>{const input=${issueField};input.focus();input.value='候选';input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await wait("document.querySelectorAll('.issue-results button').length===1");
 const picker=await run(`(()=>{const list=document.querySelector('.issue-results'),button=list.querySelector('button');return {inBody:list.parentElement===document.body,candidate:button.classList.contains('candidate'),label:button.textContent,value:${issueField}.value};})()`);
 assert.equal(picker.inBody,true,'批量候选浮层应挂在 body');
 assert.equal(picker.candidate,true,'批量候选使用 candidate 样式');
 assert.equal(picker.label,'DEMO-900候选需求单','批量候选展示工单号与标题');
 assert.equal(picker.value,'候选','选中前不写回工单号');
 await run("document.querySelector('.issue-results button').click()");
 await wait(`${issueField}.value==='DEMO-900'`);
 assert.equal(await run("document.querySelectorAll('.issue-results').length"),0,'选中后候选应收起');
 assert.equal(await run(`${issueField}.readOnly`),false,'需求类工单保持可编辑');
 for(let n=0;n<40&&!state.drafts.some(row=>row.issue==='DEMO-900');n++)await new Promise(resolve=>setTimeout(resolve,50));
 assert.ok(state.drafts.some(row=>row.issue==='DEMO-900'),'选中工单应保存到草稿');

 assert.equal(errors.length,0,errors.join('\n'));
 console.log('BATCH_UI_PASS');window.destroy();app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
