import {templates} from './templates.js';
import {typeMapping,monthlyTasks,requirementTasks,taskForType,validateRecord,isCompletedItem} from '../worklogs.js';
import {attachIssueClear,refreshIssueClear} from './issue-input.js';
import {openRecordEditor} from './record-editor.js';
import {buildGrid,monthRange,shiftMonth,cellLines,dayLines} from '../timesheet.js';
import {createPlanner} from './planner.js';
import {createAiAssistants} from './ai-assistants.js';
import {emptyState, emptyInline} from './empty-state.js';

const $ = selector=>document.querySelector(selector);
const main=$('#content');
const defaultCommonTypes=['需求分析','需求分析评审','概要设计','规格撰写','4.0应用开发','日常综合'];
let snapshot, page='daily', types=Object.keys(typeMapping), selectedType='需求分析', issueSelection=null, selectedFile=null, noteRecords=[], step=1, activeBatch=null;
// 个人事项 / 需求池：与 JIRA 无关的独立数据，切页时保活，靠 plannerSave 落盘。
const planner=createPlanner({call,toast,prefillDaily,navigate});
// AI 提效三页（需求澄清 / 会议纪要 / 建单助手）共用一个模块，会话存在 assistant.json。
const ai=createAiAssistants({call,toast,planner,navigate});
// 工时表：当前月份、缓存（同月不重复请求）、请求中标记、错误信息
const sheet={month:'',data:null,loading:false,error:'',source:'',stale:false};
const localToday=()=>new Date().toLocaleDateString('sv-SE');
// 「今天」只在打开页面那一刻算一次会被应用不重启就跨天的问题坑到：日期口径一律现算。
const dayOffset=(offset=0)=>{const day=new Date();day.setDate(day.getDate()-offset);return day.toLocaleDateString('sv-SE');};
// daily() 上次自动填的「今天」，用于跨天回到页面时校正表单日期
let dailyMountDay='';
const escapeText=value=>String(value ?? '').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const labelDay=day=>day ? new Date(day+'T12:00:00').toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'short'}) : '待定日期';
let toastTimer;
const pageViews = new Map();
const submissionBatches = new Map();
const releasedBatches = new Set();
let drawerDesiredOpen = false;
let repairJiraConnection = false;
// 由「AI 润色」的「去配置」置位：进设置页后直接展开 Agent 区块。
let focusAgentOnSettings = false;

function sourceKey(flow=page,fileId=selectedFile?.id) {
 return flow==='batch' ? 'batch/'+(fileId||'') : 'daily';
}
function batchSource(batch) {
 const item=batch.items?.[0];
 return item?.source==='批量填报' ? sourceKey('batch',item.sourceFile) : 'daily';
}
function rememberBatch(batch) {
 if(!batch || batch.returnedToDrafts || releasedBatches.has(batch.id))return;
 submissionBatches.set(batchSource(batch),batch);
}
function currentBatch() {
 return submissionBatches.get(sourceKey());
}
function setSubmissionButton(records) {
 const button=$('#submit');
 if(!button)return;
 const batch=currentBatch();
 const pending=batch && (batch.running || batch.items.some(item=>!isCompletedItem(item)));
 const submittedIds=new Set(batch?.items.filter(item=>item.status!=='deleted').map(item=>item.id) || []);
 const newRecords=records.some(row=>!submittedIds.has(row.id));
 const reopen=batch && (pending || !newRecords);
 button.textContent=reopen?'查看本次提交':'确认提交';
 button.disabled=!reopen && !records.length;
}

// 错误由业务接口返回可读原因，渲染层只负责就近显示和继续操作。
function toast(message){$('#toast').textContent=message;$('#toast').classList.add('visible');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').classList.remove('visible'),4500);}
async function call(name,payload={}){
 const response=await window.workbench.call(name,payload);
 if(!response.ok)throw Object.assign(new Error(response.error),{code:response.code,field:response.field});
 return response.value;
}
async function refresh(){
 snapshot=await call('initialize');
 planner.refreshNav();
 const liveTypes=snapshot.config.jira?.typeNames;
 types=Array.isArray(liveTypes)?Object.keys(typeMapping).filter(name=>liveTypes.includes(name)):Object.keys(typeMapping);
 for(const batch of snapshot.state.batches || [])rememberBatch(batch);
 const rows=document.querySelectorAll('.status-value');
 rows[0].innerHTML='<i></i>'+escapeText(snapshot.config.jira ? snapshot.config.jira.username : '未配置');
 rows[1].innerHTML='<i></i>'+escapeText((snapshot.config.agent?.mode==='custom'?'直连模型服务':snapshot.config.agent?.engine) || '未配置');
 rows[0].className='status-value '+(snapshot.config.jira?'status-good':'status-idle');
 rows[1].className='status-value '+(snapshot.config.agent?'status-good':'status-idle');
 const dailyNav=$('[data-page=daily]');
 let draftBadge=dailyNav.querySelector('.badge');
 if(!draftBadge){draftBadge=document.createElement('span');draftBadge.className='badge';dailyNav.append(draftBadge);}
 const dailyCount=snapshot.state.drafts.filter(row=>row.source!=='批量填报').length;
 draftBadge.hidden=!dailyCount;draftBadge.textContent=dailyCount;
 const todayRows=(snapshot.state.drafts || []).filter(row=>row.day===snapshot.today);
 rows[2].textContent=todayRows.length+' 条 · '+todayRows.reduce((sum,row)=>sum+Number(row.hours||0),0)+' h';
}
const safe = action=>async event=>{try{await action(event);}catch(error){toast(error.message);}};
document.querySelectorAll('[data-page]').forEach(button=>button.onclick=safe(()=>navigate(button.dataset.page)));
document.querySelectorAll('[data-plan-view]').forEach(button=>button.onclick=safe(()=>openPlanView(button.dataset.planView)));

/** 事项区入口：需求池 / 甘特图各自一页，其余视图都在「事项」页里切换。 */
async function openPlanView(view){
 const target=(view==='demands'||view==='gantt')?'demands':'tasks';
 if(page!==target||!planner.state.onScreen)await navigate(target);
 planner.setView(view);
 document.querySelectorAll('[data-page]').forEach(button=>button.classList.remove('active'));
}
/** 事项 → 工时填报：把标题和工时带进填报表单。 */
async function prefillDaily(prefill){
 await planner.flush();
 if(page!=='daily')await navigate('daily');
 const description=$('#description'),hoursField=$('#hours');
 if(description&&prefill&&prefill.title){
  description.value=prefill.title;
  description.dispatchEvent(new Event('input',{bubbles:true}));
 }
 if(hoursField&&Number(prefill&&prefill.hours)>0){
  hoursField.value=String(prefill.hours);
  hoursField.dispatchEvent(new Event('input',{bubbles:true}));
 }
 description&&description.focus();
 toast('已从事项带入：'+(prefill&&prefill.title?prefill.title:''));
}
async function navigate(next){
 if(page.startsWith('ai-')&&next!==page)await ai.leave();
 if(['tasks','demands'].includes(page)&&!['tasks','demands'].includes(next)){await planner.flush();planner.leave();}
 if(['daily','batch'].includes(page) && main.children.length){
  const view=document.createDocumentFragment();
  while(main.firstChild)view.append(main.firstChild);
  pageViews.set(page,view);
 }
 document.querySelector('.date-popover')?.remove();document.querySelector('.hours-popover')?.remove();document.querySelector('.issue-results')?.remove();
 page=next;await refresh();
 document.querySelectorAll('[data-page]').forEach(button=>button.classList.toggle('active',button.dataset.page===page));
 $('#pageStyle').disabled=page!=='batch'&&page!=='history';$('#historyStyle').disabled=page!=='history';$('#weeklyStyle').disabled=page!=='weekly';
 const cached=pageViews.get(page);
 if(cached){
  main.replaceChildren(cached);pageViews.delete(page);
  if(page==='daily'){
   // 跨了一天再回到这一页：如果日期还停在自动填的那个「今天」，就跟真实日期走
   const now=dayOffset(0);
   if(dailyMountDay && dailyMountDay!==now && $('#date').value===dailyMountDay){
    $('#date').value=now;$('#dateLabel').textContent=labelDay(now);dailyMountDay=now;
   }
   const query=$('#issue').value;renderDailyTypes();renderTask();
   if(!monthlyTasks.includes(typeMapping[selectedType])&&!issueSelection)$('#issue').value=query;
   renderQueue();
  }else showStep(step);
  return;
 }
 main.innerHTML=templates[page] || '';
 if(page.startsWith('ai-')){await ai.open(page,main);return;}
 if(page==='daily')daily();
 if(page==='batch')await batch();
 if(page==='history')history();
 if(page==='weekly')await weekly();
 if(page==='settings')await settings();
 if(page==='tasks')planner.enter(main,planner.state.view==='demands'||planner.state.view==='gantt'?'all':planner.state.view);
 if(page==='demands')planner.enter(main,planner.state.view==='gantt'?'gantt':'demands');
}

function calendar(anchor,value,onSelect,{min='',max=localToday()}={}){
 document.querySelector('.date-popover')?.remove();
 const popup=document.createElement('div');popup.className='date-popover';popup.setAttribute('role','dialog');popup.setAttribute('aria-label','选择工作日期');
 let shown=new Date((value||max)+'T12:00:00');
 const render=()=>{
  popup.replaceChildren();
  const head=document.createElement('div');head.className='date-head';
  head.innerHTML='<button aria-label="上个月">‹</button><strong>'+shown.getFullYear()+'年'+(shown.getMonth()+1)+'月</strong><button aria-label="下个月">›</button>';
  head.firstChild.onclick=()=>{shown=new Date(shown.getFullYear(),shown.getMonth()-1,1);render();};
  head.lastChild.onclick=()=>{shown=new Date(shown.getFullYear(),shown.getMonth()+1,1);render();};popup.append(head);
  const grid=document.createElement('div');grid.className='calendar-grid';
  for(const weekday of ['一','二','三','四','五','六','日']){const span=document.createElement('span');span.textContent=weekday;grid.append(span);}
  const first=(new Date(shown.getFullYear(),shown.getMonth(),1).getDay()+6)%7;
  for(let i=0;i<first;i++)grid.append(document.createElement('span'));
  for(let day=1;day<=new Date(shown.getFullYear(),shown.getMonth()+1,0).getDate();day++){
   const key=shown.getFullYear()+'-'+String(shown.getMonth()+1).padStart(2,'0')+'-'+String(day).padStart(2,'0');
   const button=document.createElement('button');button.textContent=day;button.disabled=key>max || Boolean(min && key<min);button.classList.toggle('current',key===value);button.setAttribute('aria-label',key);
   button.onclick=()=>{onSelect(key);popup.remove();};grid.append(button);
  }
  popup.append(grid);
 };
 render();(anchor.closest('dialog')||document.body).append(popup);
 const rect=anchor.getBoundingClientRect();popup.style.left=Math.min(rect.left,innerWidth-280)+'px';popup.style.top=Math.min(rect.bottom+6,innerHeight-popup.offsetHeight-8)+'px';
 const close=event=>{if(!popup.contains(event.target)&&event.target!==anchor&&!anchor.contains(event.target)){popup.remove();document.removeEventListener('pointerdown',close);}};
 setTimeout(()=>document.addEventListener('pointerdown',close),0);
 popup.onkeydown=event=>{if(event.key==='Escape')popup.remove();};
}
function hourOptions(input,onValue){
 document.querySelector('.hours-popover')?.remove();
 const popup=document.createElement('div');popup.className='hours-popover';
 for(const value of [.5,1,1.5,2,2.5,3]){
  const button=document.createElement('button');button.textContent=value;button.onmousedown=event=>{event.preventDefault();onValue(value);popup.remove();};popup.append(button);
 }
 (input.closest('dialog')||document.body).append(popup);const rect=input.getBoundingClientRect();popup.style.left=Math.min(rect.left,innerWidth-280)+'px';popup.style.top=(rect.bottom+5)+'px';input.onblur=()=>setTimeout(()=>popup.remove(),100);
}
function renderDailyTypes(){
 const common=snapshot.config.commonTypes || defaultCommonTypes;
 const visible=common.filter(name=>types.includes(name)),remaining=types.filter(name=>!visible.includes(name));
 $('#types').innerHTML=visible.map(name=>'<button class="chip '+(name===selectedType?'selected':'')+'" type="button" data-type="'+escapeText(name)+'">'+escapeText(name)+'</button>').join('')+(remaining.length?'<button type="button" class="chip" id="moreTypes">更多 '+remaining.length+'</button>':'');
 document.querySelectorAll('[data-type]').forEach(button=>button.onclick=()=>{selectedType=button.dataset.type;renderDailyTypes();renderTask();});
 if($('#moreTypes'))$('#moreTypes').onclick=()=>typeDialog(false);
 if(types.includes(selectedType)&&!visible.includes(selectedType)){const current=document.createElement('span');current.className='type-value';current.textContent='当前：'+selectedType;$('#types').append(current);}
 if(!types.includes(selectedType)){const warning=document.createElement('span');warning.className='inline-error';warning.textContent='当前工时类型已失效，请重新选择';$('#types').append(warning);}
}
function typeDialog(configure){
 const dialog=document.createElement('dialog');dialog.className='type-dialog';
 const common=snapshot.config.commonTypes||defaultCommonTypes,options=configure?types:types.filter(name=>!common.includes(name));
 dialog.setAttribute('aria-labelledby','typeDialogTitle');
 dialog.innerHTML='<div class="dialog-heading"><h2 id="typeDialogTitle">'+(configure?'设置常用工时类型':'更多工时类型')+'</h2><button type="button" class="close-dialog" data-close aria-label="关闭类型面板">×</button></div><p>'+(configure?'勾选的类型会直接展示在填报表单，其余类型保留在“更多”中。':'选择后自动匹配子任务；常用类型可以通过“自定义”放到表单上。')+'</p><div class="type-options">'+options.map(name=>configure?'<label><input type="checkbox" value="'+escapeText(name)+'" '+(common.includes(name)?'checked':'')+'>'+escapeText(name)+'</label>':'<button type="button" class="'+(name===selectedType?'selected':'')+'" data-value="'+escapeText(name)+'">'+escapeText(name)+'</button>').join('')+'</div><div class="dialog-footer">'+(configure?'<span data-count></span><button type="button" class="primary" data-save>保存常用项</button>':'')+'</div>';
 document.body.append(dialog);dialog.showModal();
 dialog.querySelector('[data-close]').onclick=()=>dialog.remove();
 dialog.oncancel=()=>dialog.remove();
 dialog.querySelectorAll('[data-value]').forEach(button=>button.onclick=()=>{selectedType=button.dataset.value;dialog.remove();renderDailyTypes();renderTask();});
 if(configure){
  const updateCount=()=>{dialog.querySelector('[data-count]').textContent='已选 '+dialog.querySelectorAll('input:checked').length+' 项';};
  dialog.querySelector('.type-options').onchange=updateCount;updateCount();
  // Render the configuration returned by the successful save immediately; reopening still reads the persisted value.
  dialog.querySelector('[data-save]').onclick=safe(async()=>{snapshot.config=await call('saveCommonTypes',{types:[...dialog.querySelectorAll('input:checked')].map(input=>input.value)});dialog.remove();renderDailyTypes();toast('常用类型已更新');});
 }
}
function renderTask(){
 const input=$('#issue'),optional=Boolean(requirementTasks[selectedType]),day=$('#date').value;
 if(input.readOnly&&optional)input.value='';
 const task=taskForType(selectedType,Boolean(issueSelection?.key || optional&&input.value.trim())),monthly=monthlyTasks.includes(task);
 const binding=snapshot.state.bindings?.[day.slice(0,7)];
 const wasReadonly=input.readOnly;input.readOnly=monthly&&!optional;
 $('#issueLabel').textContent=optional?'关联需求／综合工时单':monthly?'关联综合工时单':'关联需求工单';
 input.placeholder=optional?'输入需求单号或标题，留空使用月度工单':'输入工单号或标题关键词';
 if(monthly&&!optional)input.value=binding?binding.key+' · '+binding.title:day.slice(0,7)+' 产品综合工时管理';
 else if(issueSelection?.key)input.value=issueSelection.key+(issueSelection.title?' · '+issueSelection.title:'');
 else if(wasReadonly)input.value='';
 $('#monthlyStatus').hidden=!monthly;
 $('#monthlyStatus').textContent=binding?(optional?'使用月度工单 · ':'已创建 · ')+binding.key+' · '+binding.title:(optional?'未指定需求单时使用 ':'')+day.slice(0,7)+' 综合工时单 · 提交时查找或创建';
 $('#subtasks').innerHTML=(monthly?monthlyTasks:['需求调研及分析','概要设计及评审','规格撰写及评审','开发协同及验收','UI设计']).map(name=>{
 const exists=issueSelection?.subtasks?.some(row=>(row.fields?.summary || row.title)===name);
 return '<button type="button" class="chip '+(name===task?'selected':'')+'" '+(name!==task?'disabled':'')+'><span>'+escapeText(name)+'</span><span class="task-status">'+(exists?'已创建':'未创建 · 提交时自动创建')+'</span></button>';
 }).join('');
 refreshIssueClear(input);
}
function issueSearch(input,chosen,onQuery=()=>{}){
 const refreshClear=attachIssueClear(input);
 let timer,revision=0;input.oninput=()=>{
  const current=++revision,query=input.value.trim();
  onQuery();clearTimeout(timer);document.querySelectorAll('.issue-results').forEach(list=>list.remove());
  if(!query)return;
  timer=setTimeout(safe(async()=>{
   const response=await call('searchIssues',{query});const rows=response.issues || response;
   // A completed selection or a cleared query must not be replaced by an older search response.
   if(current!==revision)return;
   const list=document.createElement('div');list.className='issue-results';
   if(!rows.length){
    const empty=document.createElement('div');empty.className='issue-results issue-pending';
    empty.textContent='没有匹配的工单，换个单号或关键词试试';
    list.append(empty);
   }
   for(const row of rows){
    const label=row.key+' · '+(row.title || row.fields?.summary || '');
    const button=document.createElement('button');button.type='button';
    const name=document.createElement('span');name.className='issue-name';name.textContent=label;button.append(name);
    // 输入的是子任务号时，候选是它所属的需求，这里把关系写清楚。
    if(row.hint){const hint=document.createElement('span');hint.className='issue-hint';hint.textContent=row.hint;button.append(hint);}
    button.onclick=safe(async()=>{
     const selection=++revision;clearTimeout(timer);list.remove();
     // 详情要读服务器，先给个明确反馈，避免看着像「没选中」。
     const pending=document.createElement('div');pending.className='issue-results issue-pending';
     pending.textContent='正在读取 '+row.key+' …';input.parentElement.append(pending);
     let detail;
     try{detail=await call('getIssue',{key:row.key});}
     finally{pending.remove();}
     if(selection!==revision)return;
     const {hint,matched,...clean}=row;
     chosen({...clean,...detail,subtasks:detail.subtasks || detail.fields?.subtasks || []});input.value=label;refreshClear();
    });list.append(button);}
   if(!rows.length)list.textContent='没找到「'+query+'」对应的工单：可以试工单号或需求标题关键词；输入子任务号会自动带出它所属的需求。';
   input.parentElement.append(list);
  }),280);
 };
}
function daily(){
 // 「今天 / 昨天」按点击那一刻的真实日期算，应用开着不关、跨天也不会停在开启那天
 const shortcuts=()=>[dayOffset(0),dayOffset(1)];
 dailyMountDay=dayOffset(0);
 $('#date').value=dailyMountDay;$('#dateLabel').textContent=labelDay(dailyMountDay);
 const setDay=day=>{$('#date').value=day;$('#dateLabel').textContent=labelDay(day);const list=shortcuts();document.querySelectorAll('[data-date]').forEach((button,index)=>button.classList.toggle('selected',day===list[index]));renderTask();};
 document.querySelectorAll('[data-date]').forEach((button,index)=>button.onclick=()=>{setDay(shortcuts()[index]);});
 $('#dateButton').onclick=()=>calendar($('#dateButton'),$('#date').value,setDay,{max:dayOffset(0)});
 const syncHours=()=>document.querySelectorAll('[data-hours]').forEach(button=>button.classList.toggle('selected',Number($('#hours').value)===Number(button.dataset.hours)));
 document.querySelectorAll('[data-hours]').forEach(button=>button.onclick=()=>{$('#hours').value=button.dataset.hours;syncHours();});
 $('#hours').addEventListener('input',syncHours);
 for(const field of ['date','description','hours','issue']){
  $('#'+field).addEventListener('input',()=>{$('#'+field+'-error').hidden=true;$('#'+field).removeAttribute('aria-invalid');$('#entryError').textContent='';});
 }
 $('#configureTypes').onclick=()=>typeDialog(true);
 $('[data-open-batch]').onclick=safe(()=>navigate('batch'));
 issueSearch($('#issue'),row=>{issueSelection=row;renderTask();},()=>{issueSelection=null;renderTask();});
 $('#entry').onsubmit=safe(async event=>{
  event.preventDefault();const task=taskForType(selectedType,Boolean(issueSelection?.key)),monthly=monthlyTasks.includes(task);
  const record={id:$('#entry').dataset.editId || undefined,day:$('#date').value,title:$('#description').value,hours:$('#hours').value,type:selectedType,task,issue:monthly?'':issueSelection?.key,issueTitle:monthly?'':issueSelection?.title,source:'按天填报'};
  try{
   if(requirementTasks[selectedType]&&$('#issue').value.trim()&&!issueSelection?.key)throw Object.assign(new Error('请选择候选需求单，或清空后使用月度工单'),{field:'issue'});
   validateRecord(record,{today:dayOffset(0)});if(!types.includes(record.type))throw new Error('请选择当前可用的工时类型');
  }
  catch(error){
   const field={day:'date',title:'description',hours:'hours',issue:'issue',type:'issue',task:'issue'}[error.field]||'issue';
   $('#'+field+'-error').textContent=error.message;$('#'+field+'-error').hidden=false;
   $('#'+field).setAttribute('aria-invalid','true');$('#'+field).focus();$('#entryError').textContent=error.message;return;
  }
  await call('saveDraft',{record});delete $('#entry').dataset.editId;$('#description').value='';$('#entryError').textContent='';$('#description').focus();await refresh();renderQueue();
 });
 $('#submit').onclick=safe(()=>submitRecords(snapshot.state.drafts.filter(row=>row.source!=='批量填报')));
 renderDailyTypes();renderTask();renderQueue();mountSheet(setDay);
}
function renderQueue(){
 const rows=snapshot.state.drafts.filter(row=>row.source!=='批量填报');$('#records').replaceChildren();
 for(const day of [...new Set(rows.map(row=>row.day))].sort().reverse()){
  const group=rows.filter(row=>row.day===day),sum=group.reduce((total,row)=>total+Number(row.hours||0),0);
  const heading=document.createElement('div');heading.className='group-header';heading.innerHTML='<div class="group-left">'+labelDay(day)+'<span>'+group.length+' 条</span><div class="day-total">合计 <strong>'+sum+' h</strong><span> / 7.5 h · '+(sum<7.5?'还差 '+(7.5-sum)+' h':sum===7.5?'正好 7.5 h':'超出 '+(sum-7.5)+' h')+'</span></div></div>';$('#records').append(heading);
  for(const row of group){
   const item=document.createElement('article');item.className='record';item.innerHTML='<div class="record-body"><div class="record-title">'+escapeText(row.title)+'</div><div class="record-meta"><span>'+escapeText(row.issue ? row.issue+(row.issueTitle?' - '+row.issueTitle:'') : '当月综合工时单')+'</span><span>'+escapeText(row.task)+'</span><span>'+escapeText(row.type)+'</span></div></div><div class="record-hours">'+row.hours+'<small>h</small></div><div class="record-state">待提交</div><div class="record-actions"><button data-edit>编辑</button><button data-copy>复制</button><button data-delete>删除</button></div>';
   item.querySelector('.record-title').title=row.title;
   item.querySelector('[data-edit]').onclick=()=>{
    $('#entry').dataset.editId=row.id;$('#date').value=row.day;$('#dateLabel').textContent=labelDay(row.day);$('#description').value=row.title;$('#hours').value=row.hours;selectedType=row.type;
    // Returned monthly rows can contain the resolved parent key; only a requirement task represents a user-picked requirement.
    issueSelection=row.issue&&!monthlyTasks.includes(row.task)?{key:row.issue,title:row.issueTitle}:null;
    $('#issue').value=issueSelection?.key||'';renderDailyTypes();renderTask();
   };
   item.querySelector('[data-copy]').onclick=safe(async()=>{await call('saveDraft',{record:{...row,id:undefined}});await refresh();renderQueue();});
   item.querySelector('[data-delete]').onclick=safe(async()=>{await call('deleteDraft',{id:row.id});await refresh();renderQueue();});
   $('#records').append(item);
  }
 }
 if(!rows.length)$('#records').innerHTML=emptyState({
    icon:'history',
    title:'还没有待提交工时',
    hint:'在左边选好工单、填上工时和日期，点「添加」就会出现在这里，确认无误再批量提交。'
  });
 $('#summary').textContent=rows.length+' 条 · 合计 '+rows.reduce((sum,row)=>sum+Number(row.hours||0),0)+' h';
 const recovery=$('#recoveryNotice');
 recovery.hidden=!snapshot.state.recovery;
 recovery.classList.toggle('warning',Boolean(snapshot.state.recovery));
 recovery.textContent=snapshot.state.recovery?'原记录暂时无法读取，原记录已保留。可以重新填写，之后继续保存。':'';
 setSubmissionButton(rows);
 updateQueueBadge();
}

function clearReadFeedback() {
 $('#readError').hidden=true;$('#readError').textContent='';$('#read').textContent='读取并解析';
}
function showReadFailure(file,error) {
 const detail={ENOENT:'文件已移动或不存在',EACCES:'没有读取这个文件的权限',EPERM:'没有读取这个文件的权限',INVALID_FILE:'文件不在所选文件夹中'}[error.code] || error.message;
 $('#previewBody').textContent='';
 $('#readError').textContent='「'+file.name+'」读取失败：'+detail+'。请检查文件后重试。';
 $('#readError').hidden=false;$('#read').textContent='重试读取';
}

async function batch(){
 $('#step1').onclick=()=>showStep(1);$('#step2').onclick=()=>showStep(2);$('#step3').onclick=()=>showStep(3);
 $('#back').onclick=()=>showStep(1);$('#editAgain').onclick=()=>showStep(2);$('#nextReview').onclick=()=>showStep(3);
 $('#submit').onclick=safe(()=>submitRecords(noteRecords));
 $('#read').onclick=safe(async()=>{
  if(!selectedFile)throw new Error('请选择一份周文件');
  clearReadFeedback();
  $('#readProgress').hidden=false;$('#readStage').textContent='正在读取周文件';$('#readSource').textContent=selectedFile.name;$('#read').hidden=true;$('#read').disabled=true;
  $('#readCount').textContent='';$('#readMeter').removeAttribute('value');
  document.querySelectorAll('.week-file').forEach(button=>button.disabled=true);$('#step2').disabled=true;$('#step3').disabled=true;
  try{
   const file=selectedFile;
   let parsed;
   try{parsed=await call('parseNote',{file:file.id});}
   catch(error){if(page==='batch'&&selectedFile?.id===file.id)showReadFailure(file,error);return;}
   if(page!=='batch'||selectedFile?.id!==file.id)return;
   await refresh();
   const existing=new Map(snapshot.state.drafts.filter(row=>row.sourceFile===file.id).map(row=>[row.id,row]));
   const registered=new Set(snapshot.state.history.filter(row=>row.status==='success').map(row=>row.id));
   noteRecords=(parsed.records || []).filter(row=>!registered.has(row.id)).map(row=>existing.get(row.id)||({...row,source:'批量填报',sourceFile:file.id}));
   $('#readStage').textContent='正在解析工时';$('#readMeter').max=noteRecords.length||1;
   for(const [index,row] of noteRecords.entries()){
    await call('saveDraft',{record:row});$('#readCount').textContent=(index+1)+' / '+noteRecords.length+' 条';$('#readMeter').value=index+1;
   }
   if(!noteRecords.length){$('#readError').hidden=false;$('#readError').textContent=(parsed.warnings||[{message:'未找到可识别的工时记录'}]).map(value=>value.message || value).join('；');return;}
   $('#agentNotice').hidden=true;
   $('#readStage').textContent='正在生成工时建议';$('#readCount').textContent='共 '+noteRecords.length+' 条';$('#readMeter').removeAttribute('value');
   try{
    const suggestions=await call('suggest',{records:noteRecords.map(row=>({id:row.id,title:row.title}))});
    for(const suggestion of suggestions){const row=noteRecords.find(row=>row.id===suggestion.id);if(row && !row.touched){row.type=suggestion.type;row.task=suggestion.task;await call('saveDraft',{record:row});}}
    if(page==='batch'&&selectedFile?.id===file.id){$('#readCount').textContent=noteRecords.length+' / '+noteRecords.length+' 条';$('#readMeter').value=noteRecords.length;}
   }catch(error){if(page==='batch'&&$('#agentNotice')){$('#agentNotice').hidden=false;$('#agentNotice').textContent=error.message;}}
   if(page==='batch'&&selectedFile?.id===file.id)showStep(2);
  }finally{if($('#read')){
   $('#readProgress').hidden=true;$('#read').hidden=false;$('#read').disabled=false;document.querySelectorAll('.week-file').forEach(button=>button.disabled=false);
   $('#step2').disabled=!noteRecords.length;$('#step3').disabled=!noteRecords.length;
  }}
 });
 let files;
 try{files=await call('listNotes');}
 catch(error){
  $('#weekFiles').innerHTML=emptyState({
    icon:'weekly',
    title:'还没有选择周文件文件夹',
    hint:'选一个放着周报文件的文件夹，程序会自动识别并汇总成一周记录。',
    action:'<button id="chooseDirectory" class="primary">选择文件夹</button>'
  });
  $('#chooseDirectory').onclick=safe(async()=>{if(await call('chooseNotes'))await batch();});return;
 }
 $('#fileListTitle').nextElementSibling.textContent=files.length+' 份';
 $('#weekFiles').replaceChildren();
 for(const file of files){
  const button=document.createElement('button');button.className='week-file';button.innerHTML='<svg aria-hidden="true"><use href="#batch"/></svg><strong>'+escapeText(file.name)+'</strong><span class="file-range">Markdown 周文件</span>';
  button.onclick=safe(async()=>{
   selectedFile=file;clearReadFeedback();document.querySelectorAll('.week-file').forEach(el=>el.classList.toggle('selected',el===button));
   $('#previewName').textContent=file.name;$('#previewBody').textContent='';
   noteRecords=snapshot.state.drafts.filter(row=>row.sourceFile===file.id);
   $('#step2').disabled=!noteRecords.length;$('#step3').disabled=!noteRecords.length;
   try{
    const read=await call('readNote',{file:file.id});
    if(page==='batch'&&selectedFile?.id===file.id)$('#previewBody').textContent=typeof read==='string'?read:read.content;
   }catch(error){if(page==='batch'&&selectedFile?.id===file.id)showReadFailure(file,error);}
  });$('#weekFiles').append(button);
 }
 const choose=document.createElement('button');choose.textContent='更换文件夹';choose.className='quiet-link';choose.onclick=safe(async()=>{if(await call('chooseNotes'))await batch();});$('#weekFiles').append(choose);
 if(selectedFile && files.some(file=>file.id===selectedFile.id))await $('#weekFiles').children[files.findIndex(file=>file.id===selectedFile.id)].onclick();
 showStep(noteRecords.length?step:1);
}

/* ------------------------------------------------ 工时表（月度网格） */
const sheetMonth=()=>sheet.month||dayOffset(0).slice(0,7);
// 每个月缓存一份，切回已看过的月份不再读服务器
const sheetCache=new Map();
const weekdayName=['一','二','三','四','五','六','日'];

async function loadSheet(month,{force=false}={}){
 if(sheet.loading&&sheet.month===month) return;
 const cached=sheetCache.get(month);
 if(!force&&cached){sheet.month=month;sheet.data=cached;sheet.error='';paintSheet();return;}
 if(force) sheetCache.delete(month);
 sheet.loading=true;sheet.month=month;sheet.error='';
 sheet.data=cached||null;
 paintSheet();
 try{
  const result=await call('loadTimesheet',{month});
  const data={...result,grid:buildGrid({records:result.records||[],meta:result.meta||{},month,today:dayOffset(0)})};
  sheetCache.set(month,data);
  // 工时表读到的就是分析页要用的那一份：顺手同步，两个页面永远是同一份数字。
  if(result.source==='jira')syncMonthWorklogs(month,{records:result.records||[],force}).catch(()=>{});
  if(sheet.month!==month) return; // 等待期间用户又切走了，别把旧月份贴回来
  sheet.data=data;sheet.source=result.source;
 }
 catch(error){if(sheet.month===month){sheet.error=error.message;sheet.data=null;sheet.source='';}}
 finally{if(sheet.month===month){sheet.loading=false;paintSheet();}}
}

function mountSheet(onPickDay){
 const host=$('#timesheetPanel');
 if(!host) return;
 sheetPickDay=typeof onPickDay==='function'?onPickDay:null;
 // 上次提交过工时 → 缓存作废，重新读服务器。
 if(sheet.stale){sheet.stale=false;sheet.data=null;sheetCache.clear();}
 wireQueueToggle();
 if(!host.dataset.wired){
  host.dataset.wired='true';
  host.addEventListener('click',safe(async event=>{
   const button=event.target.closest('[data-sheet]');
   if(button){
    const action=button.dataset.sheet;
    if(action==='prev'||action==='next') await loadSheet(shiftMonth(sheetMonth(),action==='prev'?-1:1));
    else await loadSheet(sheetMonth(),{force:true});
    return;
   }
   const hourCell=event.target.closest('[data-cell]');
   if(hourCell){openSheetPopover(hourCell,{key:hourCell.dataset.cell,day:hourCell.dataset.cellDay});return;}
   const dayCell=event.target.closest('[data-day-total]');
   if(dayCell){openSheetPopover(dayCell,{day:dayCell.dataset.dayTotal});return;}
   const day=event.target.closest('[data-sheet-day]');
   if(day&&onPickDay){onPickDay(day.dataset.sheetDay);}
  }));
 }
 paintSheet();
 loadSheet(sheetMonth());
}

function paintSheet(){
 closeSheetPopover();
 const host=$('#timesheetPanel');
 if(!host) return;
 const month=sheetMonth();
 const data=sheet.data&&sheet.data.month===month?sheet.data:null;
 const grid=data?.grid||buildGrid({month,records:[],meta:{},today:snapshot?.today||''});
 const today=snapshot?.today||'';

 const head='<div class="sheet-head"><div class="sheet-title">工时表<span class="sheet-month">'+month.replace('-','/')+'</span>'
  +(data?'<span class="sheet-source '+(data.source==='jira'?'ok':'warn')+'">'+(data.source==='jira'?'服务器工时':'本机记录')+'</span>':'')
  +(sheet.loading?'<span class="sheet-loading">读取中…</span>':'')
  +'</div><div class="sheet-actions">'
  +'<button type="button" class="sheet-nav" data-sheet="prev" aria-label="上个月" title="上个月">‹</button>'
  +'<button type="button" class="sheet-nav" data-sheet="next" aria-label="下个月" title="下个月">›</button>'
  +'<button type="button" class="sheet-nav" data-sheet="refresh" title="重新读取该月工时">刷新</button>'
  +'</div></div>';

 const dayColumns=grid.days.map(item=>'<th class="s-day'+(item.weekend?' weekend':'')+(item.day===today?' today':'')+'" data-sheet-day="'+item.day+'" title="切到 '+item.day+'">'+String(item.date).padStart(2,'0')+'</th>').join('');
 const dayWeekdays=grid.days.map(item=>'<th class="s-weekday'+(item.weekend?' weekend':'')+'">'+weekdayName[item.weekday]+'</th>').join('');

 const body=grid.rows.length?grid.rows.map(row=>{
  const cells=grid.days.map(item=>{
   const value=row.hours[item.day];
   const open=value?' data-cell="'+escapeText(row.key)+'" data-cell-day="'+item.day+'" title="点开看这 '+fmtHours(value)+' 小时由哪几条工时组成"':'';
   return '<td class="s-cell'+(item.weekend?' weekend':'')+(item.day===today?' today':'')+(value?' filled':'')+'"'+open+'>'+(value?fmtHours(value):'')+'</td>';
  }).join('');
  const label=row.parent&&row.parent!==row.key?row.parent+' / '+row.title:row.title;
  return '<tr><td class="s-key" title="'+escapeText(row.key)+'"><span class="s-clip">'+escapeText(row.key)+'</span></td><td class="s-title" title="'+escapeText(label)+'"><span class="s-clip">'+escapeText(label)+'</span></td><td class="s-sum"><span class="s-clip">'+(row.total?fmtHours(row.total):'')+'</span></td>'+cells+'</tr>';
 }).join(''):'<tr><td class="s-empty" colspan="'+(grid.days.length+3)+'">'+(sheet.loading?'正在读取 '+month+' 的工时…':emptyInline('该月还没有工时记录','clock'))+'</td></tr>';

 const dailyRow='<tr class="s-total"><td class="s-label" colspan="3">每日工时合计</td>'
  +grid.days.map(item=>{
   const value=grid.dailyTotals[item.day];
   const open=value?' data-day-total="'+item.day+'" title="点开看这一天全部工时"':'';
   return '<td class="s-cell'+(item.weekend?' weekend':'')+(item.day===today?' today':'')+'"'+open+'>'+(value?fmtHours(value):'')+'</td>';
  }).join('')+'</tr>';
 const weekRow='<tr class="s-total"><td class="s-label" colspan="3">每周工时合计</td>'
  +grid.weeks.map(week=>'<td class="s-week" colspan="'+grid.days.filter(item=>item.week===week.index).length+'">'+(week.hours?fmtHours(week.hours):'')+'</td>').join('')+'</tr>';

 const totals=grid.totals;
 const foot='<div class="sheet-foot">'
  +'<div class="sheet-metric"><span>总计</span><strong>'+fmtHours(totals.month)+' h</strong></div>'
  +'<div class="sheet-metric"><span>本周</span><strong>'+fmtHours(totals.week)+' h</strong></div>'
  +'<div class="sheet-metric"><span>已填 '+totals.loggedDays+' 天</span><strong>'+totals.count+' 条</strong></div>'
  +'<div class="sheet-metric muted"><span>参考必填</span><strong>'+fmtHours(grid.reference.monthTarget)+' h</strong><small>'+grid.reference.workdays+' 个工作日 × '+fmtHours(grid.reference.perDay)+'h</small></div>'
  +(sheet.error?'<div class="sheet-error">'+escapeText(sheet.error)+'</div>':'')
  +'</div>';

 host.innerHTML=head
  +'<div class="sheet-scroll"><table class="sheet-table" style="--sheet-days:'+grid.days.length+'"><colgroup><col class="c-key"><col class="c-title"><col class="c-sum">'
  +grid.days.map(()=>'<col class="c-day">').join('')+'</colgroup>'
  +'<thead><tr><th class="s-key" rowspan="2">关键字</th><th class="s-title" rowspan="2">主题</th><th class="s-sum" rowspan="2">合计</th>'+dayColumns+'</tr>'
  +'<tr>'+dayWeekdays+'</tr></thead>'
  +'<tbody>'+body+'</tbody>'
  +'<tfoot>'+dailyRow+weekRow+'</tfoot></table></div>'
  +foot;
 // 打开就停在今天那一列，不用手动横向拖到本周
 requestAnimationFrame(()=>{
  const scroll=host.querySelector('.sheet-scroll');
  const target=host.querySelector('.s-day.today')||host.querySelector('.s-day');
  if(scroll&&target) target.scrollIntoView({block:'nearest',inline:'center'});
 });
}

/* ------------------------------------------------ 工时明细浮层 */
let sheetPopover=null;

function closeSheetPopover(){
 if(!sheetPopover) return;
 sheetPopover.remove();
 sheetPopover=null;
 document.querySelectorAll('.sheet-table .active').forEach(cell=>cell.classList.remove('active'));
 document.removeEventListener('pointerdown',onPopoverOutside,true);
 document.removeEventListener('keydown',onPopoverKey);
 window.removeEventListener('resize',closeSheetPopover);
 window.removeEventListener('scroll',closeSheetPopover,true);
}
const onPopoverOutside=event=>{if(sheetPopover&&!sheetPopover.contains(event.target))closeSheetPopover();};
const onPopoverKey=event=>{if(event.key==='Escape')closeSheetPopover();};

/** 点工时格：列出这一格（或这一天）由哪几条工时组成。 */
function openSheetPopover(cell,{key='',day=''}={}){
 const grid=sheet.data?.grid;
 if(!grid||!day) return;
 const lines=key?cellLines(grid,key,day):dayLines(grid,day);
 if(!lines.length) return;
 closeSheetPopover();

 const row=key?grid.rows.find(item=>item.key===key):null;
 const heading=key?day+'　'+key+(row?'　'+row.title:''):day+'　全部工时';
 const pop=document.createElement('div');
 pop.className='sheet-popover';
 pop.setAttribute('role','dialog');
 pop.setAttribute('aria-label','工时明细');
 pop.innerHTML='<header class="sp-head"><span class="sp-date">'+escapeText(heading)+'</span>'
  +'<span class="sp-sum">合计 '+fmtHours(lines.reduce((sum,line)=>sum+line.hours,0))+' h</span></header>'
  +'<div class="sp-body"><table class="sp-table"><thead><tr><th>日期</th><th>描述</th><th>已用</th></tr></thead><tbody>'
  +lines.map(line=>'<tr><td class="sp-day">'+line.day+'</td><td class="sp-desc" title="'+escapeText(line.comment||'（无描述）')+'">'+escapeText(line.comment||'（无描述）')+'</td><td class="sp-hours">'+fmtHours(line.hours)+'</td></tr>').join('')
  +'</tbody></table></div>'
  +'<footer class="sp-foot"><button type="button" class="sp-log">记录工作日志</button><button type="button" class="sp-close">关闭</button></footer>';
 document.body.append(pop);
 sheetPopover=pop;
 cell.classList.add('active');

 // 贴着格子显示：上方放不下就放下面，左右夹在窗口内。
 const rect=cell.getBoundingClientRect();
 const width=Math.min(430,window.innerWidth-24);
 pop.style.width=width+'px';
 const box=pop.getBoundingClientRect();
 let left=rect.left+rect.width/2-width/2;
 left=Math.max(12,Math.min(left,window.innerWidth-width-12));
 let top=rect.top-box.height-10;
 if(top<12) top=Math.min(rect.bottom+10,window.innerHeight-box.height-12);
 pop.style.left=Math.round(left)+'px';
 pop.style.top=Math.round(Math.max(12,top))+'px';

 pop.querySelector('.sp-close').onclick=()=>closeSheetPopover();
 pop.querySelector('.sp-log').onclick=()=>{
  const first=lines[0];
  closeSheetPopover();
  if(typeof sheetPickDay==='function') sheetPickDay(day);
  const description=$('#description'), hours=$('#hours');
  if(description){
   description.value=first.comment||'';
   description.dispatchEvent(new Event('input',{bubbles:true}));
   description.focus();
  }
  if(hours){
   hours.value=String(first.hours);
   hours.dispatchEvent(new Event('input',{bubbles:true}));
  }
  toast('已把 '+day+' 的「'+String(first.comment||'无描述').slice(0,14)+'」带入表单，确认工单后加入清单');
 };
 document.addEventListener('pointerdown',onPopoverOutside,true);
 document.addEventListener('keydown',onPopoverKey);
 window.addEventListener('resize',closeSheetPopover);
 window.addEventListener('scroll',closeSheetPopover,true);
}
let sheetPickDay=null;

function wireQueueToggle(){
 const button=$('#queueToggle');
 if(!button) return;
 const sync=()=>{
  const open=document.querySelector('.workspace')?.classList.contains('queue-open');
  button.setAttribute('aria-expanded',String(Boolean(open)));
  button.classList.toggle('on',Boolean(open));
 };
 button.onclick=()=>{document.querySelector('.workspace')?.classList.toggle('queue-open');sync();};
 sync();
 updateQueueBadge();
}

/** 顶栏「待提交清单」上的条数，跟清单内容一起刷新。 */
function updateQueueBadge(){
 const badge=$('#queueCount');
 if(!badge) return;
 const count=snapshot.state.drafts.filter(row=>row.source!=='批量填报').length;
 badge.textContent=count;
 badge.hidden=!count;
}

const fmtHours=value=>String(Math.round(Number(value||0)*100)/100);

function showStep(next){
 step=next;
 for(const [number,id] of [[1,'choosePanel'],[2,'confirmPanel'],[3,'reviewPanel']]){$('#'+id).hidden=next!==number;$('#step'+number).classList.toggle('active',next===number);if(number>1)$('#step'+number).disabled=!noteRecords.length;}
 if(next===2)renderBatchRows();
 if(next===3)reviewBatch();
}
function renderBatchRows(){
 $('#sourceName').textContent=selectedFile?.name || '';$('#recordCount').textContent=noteRecords.length+' 条记录';$('#editRows').replaceChildren();
 const groups=[...new Set(noteRecords.map(row=>row.day || ''))].sort((a,b)=>(a||'z').localeCompare(b||'z'));
 for(const day of groups){
  const records=noteRecords.filter(row=>(row.day||'')===day);const header=document.createElement('tr');header.className='date-group';header.dataset.day=day;
  header.innerHTML='<td colspan="7"><strong>'+labelDay(day)+'</strong>　'+records.length+' 条　已填 '+records.reduce((sum,row)=>sum+Number(row.hours||0),0)+' h</td>';$('#editRows').append(header);
  for(const row of records){
   const tr=document.createElement('tr');const index=noteRecords.indexOf(row);
   tr.innerHTML='<td>'+String(index+1).padStart(2,'0')+'</td><td><input data-field="title" aria-label="工作事项" value="'+escapeText(row.title)+'"></td><td><button class="date-picker" data-day aria-label="选择工作日期"><svg><use href="#calendar"/></svg><span>'+labelDay(row.day)+'</span><svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button></td><td><input data-field="hours" aria-label="工时" type="number" step="0.5" min="0.5" value="'+escapeText(row.hours)+'" placeholder="待填"></td><td><select data-field="type" aria-label="工时类型"><option value="">选择工时类型</option>'+types.map(type=>'<option '+(row.type===type?'selected':'')+'>'+escapeText(type)+'</option>').join('')+'</select></td><td><div style="position:relative"><input aria-label="关联工单" data-issue value="'+escapeText(row.issue || row.issueQuery)+'" placeholder="输入工单号"></div></td><td><span data-task>'+escapeText(row.task || '选择工时类型')+'</span></td>';
   const save=async()=>{row.touched=true;await call('saveDraft',{record:row});};
   const markMissing=()=>{
    tr.querySelector('[data-field=hours]').classList.toggle('missing',row.hours==='' || row.hours==null);
    tr.querySelector('[data-field=type]').classList.toggle('missing',!row.type);
    tr.querySelector('[data-issue]').classList.toggle('missing',!row.issue && !monthlyTasks.includes(row.task));
    tr.querySelector('[data-day]').classList.toggle('missing',!row.day);
   };
   if(row.hours==='' || row.hours==null){
    const hint=document.createElement('div');hint.className='cell-hint';hint.textContent='原文未提供';tr.querySelector('[data-field=hours]').after(hint);
   }
   markMissing();

   tr.querySelectorAll('[data-field]').forEach(input=>input.onchange=safe(async()=>{
    const hadRequirement=Boolean(row.issue || row.issueQuery)&&!monthlyTasks.includes(row.task);row[input.dataset.field]=input.value;
    if(input.dataset.field==='type'){
     row.task=taskForType(row.type,hadRequirement);
     if(monthlyTasks.includes(row.task)){row.issue='';row.issueTitle='';row.issueQuery='';}
     tr.querySelector('[data-task]').textContent=row.task || '';
     const issueInput=tr.querySelector('[data-issue]'),optional=Boolean(requirementTasks[row.type]);
     issueInput.readOnly=monthlyTasks.includes(row.task)&&!optional;
     issueInput.value=issueInput.readOnly?(row.day?.slice(0,7)||'对应月份')+' 综合工时单':row.issue || row.issueQuery || '';
     issueInput.placeholder=optional?'留空使用月度工单':'输入工单号';
     refreshIssueClear(issueInput);
    }
    await save();markMissing();updateBatchTotals();
   }));
   tr.querySelector('[data-day]').onclick=()=>calendar(tr.querySelector('[data-day]'),row.day,day=>{row.day=day;safe(async()=>{await save();renderBatchRows();})()},sourceWeekRange());
   const hours=tr.querySelector('[data-field=hours]');hours.addEventListener('blur',updateBatchTotals);hours.onfocus=()=>hourOptions(hours,value=>{hours.value=value;hours.dispatchEvent(new Event('change'));});
   const input=tr.querySelector('[data-issue]');
   const optional=Boolean(requirementTasks[row.type]);
   if(monthlyTasks.includes(row.task)){
    input.readOnly=!optional;input.value=optional?'':(row.day?.slice(0,7)||'对应月份')+' 综合工时单';
   }
   if(optional)input.placeholder='留空使用月度工单';
   // Rows may switch from a monthly type to a requirement type without being rebuilt.
   issueSearch(input,issue=>{
    row.issue=issue.key;row.issueTitle=issue.title;row.issueQuery='';row.task=taskForType(row.type,true);tr.querySelector('[data-task]').textContent=row.task;
    markMissing();safe(save)();updateBatchTotals();if(step===3)reviewBatch();
   },()=>{
    // Keep an unfinished query when the user returns from confirmation, so it remains selectable or clearable.
    row.issue='';row.issueTitle='';row.issueQuery=input.value;row.task=taskForType(row.type,Boolean(input.value.trim()));tr.querySelector('[data-task]').textContent=row.task || '';
    markMissing();safe(save)();updateBatchTotals();
   });
   $('#editRows').append(tr);
  }
 }
 updateBatchTotals();
}
function reviewBatch(){
 $('#reviewFile').textContent=selectedFile?.name || '';
 $('#weekTotal').textContent=noteRecords.filter(row=>row.day).reduce((sum,row)=>sum+Number(row.hours||0),0)+' h';
 const incomplete=noteRecords.filter(row=>{try{validateRecord(row,{today:dayOffset(0)});return !types.includes(row.type);}catch{return true;}});
 $('#weekPending').textContent=incomplete.length?'待补 '+incomplete.length+' 条':'';
 $('#weekRange').textContent='';
 $('#reviewRows').innerHTML=[...new Set(noteRecords.map(row=>row.day||''))].sort().map(day=>{
 const rows=noteRecords.filter(row=>(row.day||'')===day);return '<tr><td>'+labelDay(day)+'</td><td>'+rows.length+' 条</td><td>'+rows.reduce((sum,row)=>sum+Number(row.hours||0),0)+' h</td><td>'+rows.filter(row=>incomplete.includes(row)).length+' 处</td></tr>';
 }).join('');
 $('#reviewStatus').textContent=incomplete.length?'请返回填报补齐后提交':'已可提交';
 setSubmissionButton(noteRecords);if(incomplete.length&&!currentBatch())$('#submit').disabled=true;
}
// A chosen source week constrains row calendars; an undated file gets its range from the first explicit work date.
function sourceWeekRange() {
 const known=selectedFile?.weekStart || noteRecords.find(row=>row.day)?.day;
 if(!known)return {max:dayOffset(0)};
 const monday=new Date(known+'T12:00:00');monday.setDate(monday.getDate()-(monday.getDay()+6)%7);
 const sunday=new Date(monday);sunday.setDate(sunday.getDate()+6);
 const min=monday.toLocaleDateString('sv-SE'),end=sunday.toLocaleDateString('sv-SE');
 return {min,max:end<dayOffset(0)?end:dayOffset(0)};
}
function updateBatchTotals() {
 if(page!=='batch'||!$('#editRows'))return;
 for(const header of document.querySelectorAll('#editRows .date-group')){
  const rows=noteRecords.filter(row=>(row.day||'')===header.dataset.day);
  header.firstElementChild.innerHTML='<strong>'+escapeText(labelDay(header.dataset.day))+'</strong>　'+rows.length+' 条　已填 '+rows.reduce((sum,row)=>sum+(Number(row.hours)||0),0)+' h';
 }
 const pending=noteRecords.filter(row=>{try{validateRecord(row,{today:dayOffset(0)});return false;}catch{return true;}}).length;
 $('#summary').textContent='已填 '+noteRecords.reduce((sum,row)=>sum+(Number(row.hours)||0),0)+' h'+(pending?'　待补 '+pending+' 条':'');
}
async function submitRecords(records){
 const existing=currentBatch();
 const oldIds=new Set(existing?.items.filter(item=>item.status!=='deleted').map(item=>item.id)||[]);
 if(existing && (existing.running || existing.items.some(item=>!isCompletedItem(item)) || !records.some(row=>!oldIds.has(row.id)))){
  activeBatch=existing.id;await showBatch(await call('getBatch',{id:existing.id}),{open:true});return;
 }
 const valid=records.filter(row=>{try{validateRecord(row,{today:dayOffset(0)});return types.includes(row.type);}catch{return false;}});
 if(!valid.length)throw new Error('请先补齐待提交事项');
 const batch=await call('startSubmission',{records:valid});activeBatch=batch.id;rememberBatch(batch);await showBatch(batch,{open:true});
 if(page==='daily')setSubmissionButton(snapshot.state.drafts.filter(row=>row.source!=='批量填报'));
 if(page==='batch')setSubmissionButton(noteRecords);
}
async function restoreUnfinished(batch) {
 await call('returnToDrafts',{batchId:batch.id});
 releasedBatches.add(batch.id);submissionBatches.delete(batchSource(batch));
 drawerDesiredOpen=false;$('#submissionView').close();activeBatch=null;
 const origin=batchSource(batch).startsWith('batch/')?'batch':'daily';
 await navigate(origin);
 if(origin==='batch'){
  const ids=new Set(batch.items.filter(item=>!isCompletedItem(item)).map(item=>item.id));
  noteRecords=snapshot.state.drafts.filter(row=>ids.has(row.id));
  const source=noteRecords[0]?.sourceFile;
  if(source)selectedFile={...(selectedFile||{}),id:source,name:selectedFile?.id===source?selectedFile.name:source};
  showStep(2);
 }
}
async function showBatch(batch,{open=false}={}){
 if(!batch)return;
 rememberBatch(batch);if(open)drawerDesiredOpen=true;
 const drawer=$('#submissionView'),items=batch.items||[];
 const successes=items.filter(item=>item.status==='success');
 const failures=items.filter(item=>['failed','uncertain','duplicate'].includes(item.status));
 const waiting=items.filter(item=>item.status==='waiting');
 const working=items.find(item=>['creating','submitting','retrying'].includes(item.status));
 const processed=successes.length+failures.length+items.filter(item=>item.status==='deleted').length;
 const registeredHours=successes.reduce((sum,item)=>sum+Number(item.hours),0);
 const title=batch.running?'提交进度':'提交结果';
 drawer.classList.add('submission-view');
 drawer.setAttribute('aria-label',title);
 drawer.innerHTML='<header class="result-header"><h2 id="submissionDrawerHeading" tabindex="-1">'+title+'</h2><span class="result-count">本次 '+items.length+' 条</span><button class="result-close" aria-label="关闭抽屉"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10m0-10L5 15"/></svg></button></header><div class="result-summary"><div class="result-lead"><span class="result-caption">已登记工时</span><strong class="result-hours batch-total">'+registeredHours+'<small> h</small></strong></div><div class="result-meter"><div class="result-tally"><span class="result-good">'+successes.length+' 条已登记</span>'+(failures.length?'<span class="result-warn">'+failures.length+' 条失败</span>':'')+(waiting.length?'<span class="result-secondary">'+waiting.length+' 条待提交</span>':'')+'</div>'+(batch.running?'<span class="result-progress-label">已处理 '+processed+' / '+items.length+' 条</span><progress class="result-progress" aria-label="本次提交进度" max="'+Math.max(items.length,1)+'" value="'+processed+'"></progress>':'')+'</div></div><div class="result-rows submission-rows"></div><footer class="result-footer"></footer>';
 const close=()=>{drawerDesiredOpen=false;drawer.close();};
 drawer.querySelector('.result-close').onclick=close;
 drawer.oncancel=()=>{drawerDesiredOpen=false;};
 drawer.onclick=event=>{if(event.target===drawer){const box=drawer.getBoundingClientRect();if(event.clientX<box.left||event.clientX>=box.right||event.clientY<box.top||event.clientY>=box.bottom)close();}};
 const footer=drawer.querySelector('.result-footer');
 const unfinished=items.some(item=>!isCompletedItem(item));
 if(batch.running){
  const current=Math.max(items.indexOf(working),0)+1;
  footer.innerHTML='<span class="result-footer-note">正在处理第 '+current+' 条</span>';
 } else {
  footer.innerHTML='<a class="result-history" href="#">查看填报记录</a><button class="result-continue" data-return '+(unfinished?'data-edit':'')+'>'+(unfinished?'返回填报':'继续填报')+'</button>';
  footer.querySelector('.result-history').onclick=safe(async event=>{event.preventDefault();close();await navigate('history');});
  footer.querySelector('[data-return]').onclick=safe(async()=>{
   if(unfinished)return restoreUnfinished(batch);
   close();await refresh();if(page==='daily')renderQueue();if(page==='history')history();if(page==='batch')reviewBatch();
  });
 }
 const labels={waiting:'待提交',creating:'正在创建',submitting:'提交中',retrying:'重试中',success:'已登记',failed:'失败',uncertain:'待核对',duplicate:'疑似重复',deleted:'已删除'};
 for(const item of items){
  const row=document.createElement('article');row.className='result-row submission-row';row.dataset.itemId=item.id;row.dataset.state=item.status;
  const day=item.day?Number(item.day.slice(5,7))+'月'+Number(item.day.slice(8))+'日':'待定日期';
  const status=item.status==='creating'&&item.creationLabel?item.creationLabel:(labels[item.status]||item.status);
  row.innerHTML='<div class="result-row-top"><strong class="result-item-title">'+escapeText(item.title)+'</strong><span class="result-item-hours">'+escapeText(item.hours)+' h</span></div><div class="result-meta meta">'+[day,item.targetKey||item.issue||'综合工时单',item.task,item.type].filter(Boolean).map(escapeText).join(' · ')+'</div><div class="result-outcome outcome"><span class="result-line-status">'+escapeText(status)+'</span>'+(item.worklogId&&item.status!=='deleted'?'<span class="result-log">工时 ID · '+escapeText(item.worklogId)+'</span>':'')+'</div>'+(item.error?'<p class="result-note inline-error">'+escapeText(item.error)+'</p>':'');
  const outcome=row.querySelector('.result-outcome');
  if(['failed','duplicate','uncertain'].includes(item.status)){
   const button=document.createElement('button');button.className='result-action';
   const repairOnly=item.status==='failed'&&item.retryable===false;
   button.textContent=item.status==='uncertain'?'核对结果':item.status==='duplicate'?'确认仍要登记':repairOnly?'返回修正':'重试';
   button.disabled=batch.running;
   button.onclick=safe(async()=>{
    if(repairOnly)return restoreUnfinished(batch);
    const next=await call('retry',{batchId:batch.id,itemId:item.id,allowDuplicate:item.status==='duplicate'});await showBatch(next,{open:true});
   });outcome.append(button);
   if(item.code==='AUTH' || item.code==='AUTHENTICATION' || item.code==='UNAUTHORIZED' || /登录|认证/.test(item.error||'')){
    const repair=document.createElement('button');repair.className='result-action';repair.textContent='重新连接';repair.disabled=batch.running;repair.onclick=safe(async()=>{close();repairJiraConnection=true;await navigate('settings');});outcome.append(repair);
   }
  }
  drawer.querySelector('.result-rows').append(row);
 }
 if(drawerDesiredOpen&&!drawer.open)drawer.showModal();
 if(page==='daily')setSubmissionButton(snapshot.state.drafts.filter(row=>row.source!=='批量填报'));
 if(page==='batch')setSubmissionButton(noteRecords);
}
window.workbench.onUpdate(batch=>{
 rememberBatch(batch);
 // 有工时真正落到 JIRA 之后，下次回到工时填报页重新读服务器数据。
 if(batch.status!=='running'&&(batch.items||[]).some(item=>item.worklogId||item.status==='success'))sheet.stale=true;
 if(batch.id===activeBatch)showBatch(batch).catch(error=>toast(error.message));
});
setInterval(async()=>{
 if(!activeBatch)return;
 try{const batch=await call('getBatch',{id:activeBatch});if(batch?.running)await showBatch(batch);}catch{}
},1200);


/* ---- 月度投入分析的数据源：与「工时表」共用同一份 JIRA 服务器工时 ---- */
// Tempo 里存的是选项改名前的旧值（需求传达/需求设计/二开支持…），显示与统计统一换回现在的名字
const TYPE_RENAMES={'需求设计':'概要设计','需求传达':'传达与答疑','需求分析会议':'需求分析','文档整理':'产品知识输出','二开支持':'需求调研','系统分析':'系统分析及用例评审','需求评审':'概要与规格评审','功能验收':'产品及ui验收'};
const displayType=value=>{const name=String(value||'').trim();return TYPE_RENAMES[name]||name;};
// 该月已记下来的服务器工时：[{id,day,hours,itemKey,type,rawType}]
const savedMonthWorklogs=month=>{
 const saved=snapshot?.state?.externalWorklogs?.[month];
 return saved&&Array.isArray(saved.records)?saved:{records:[],fetchedAt:0};
};
const monthSyncState=new Map(); // month → {status:'syncing'|'idle'|'fallback'|'error', message}
const monthSyncing=new Set();
const monthSignature=records=>records.map(record=>record.id+':'+record.day+':'+record.hours+':'+record.type).sort().join('|');
// 分析页可见时由 history() 接管；同步完成后自动重画
let repaintAnalysis=()=>{};
/**
 * 把某个月的服务器工时连同每条的「产品工时类型」记进工作区：分析页和图表都只认这一份。
 * records 由工时表（loadSheet）直接传进来时不再重复读服务器；类型只对没查过的工时查一次。
 */
async function syncMonthWorklogs(month,{records=null,force=false}={}){
 const before=savedMonthWorklogs(month);
 if(monthSyncing.has(month))return before;
 if(!Array.isArray(records)){
  const cached=sheetCache.get(month);
  if(cached?.source==='jira'&&Array.isArray(cached.records))records=cached.records;
  else{
   monthSyncing.add(month);monthSyncState.set(month,{status:'syncing',message:''});repaintAnalysis();
   try{
    const data=await call('loadTimesheet',{month});
    if(data.source!=='jira'){monthSyncState.set(month,{status:'fallback',message:data.reason||'JIRA 未返回数据'});return before;}
    records=data.records||[];
   }catch(error){monthSyncState.set(month,{status:'error',message:error.message});return before;}
   finally{monthSyncing.delete(month);repaintAnalysis();}
  }
 }
 const known=new Map(before.records.map(record=>[String(record.id),{type:String(record.type||''),rawType:String(record.rawType||'')}]));
 const needTypes=records.map(record=>String(record.id)).filter(id=>!known.has(id));
 monthSyncing.add(month);monthSyncState.set(month,{status:'syncing',message:''});repaintAnalysis();
 try{
  const fetched=needTypes.length?await call('worklogTypes',{ids:needTypes.slice(0,400)})||{}:{};
  const next=records.map(record=>{
   const id=String(record.id),prior=known.get(id),rawType=prior?prior.rawType:String(fetched[id]||'').trim();
   return {id,day:String(record.day||''),hours:Number(record.hours||0),itemKey:String(record.key||record.itemKey||'未关联工单'),type:prior?prior.type:(displayType(rawType)||'未分类'),rawType};
  });
  // 该月服务器上一条工时都没有：不落盘，只记住「已经问过服务器」
  if(!next.length){monthSyncState.set(month,{status:'idle',message:'',fetched:true});return before;}
  if(!force&&monthSignature(next)===monthSignature(before.records)){monthSyncState.set(month,{status:'idle',message:'',fetched:true});return before;}
  await call('saveExternalWorklogs',{month,records:next});
  await refresh();
  monthSyncState.set(month,{status:'idle',message:'',fetched:true});
  return savedMonthWorklogs(month);
 }catch(error){
  monthSyncState.set(month,{status:'error',message:error.message});
  return before;
 }finally{
  monthSyncing.delete(month);repaintAnalysis();
 }
}

/** The dialog keeps the affected work visible; a remote failure leaves it open for the user to retry. */
function confirmDeleteRecord(row,renderHistory){
 const dialog=document.createElement('dialog');dialog.className='delete-record-dialog';dialog.setAttribute('aria-labelledby','deleteRecordTitle');
 dialog.innerHTML='<header><h2 id="deleteRecordTitle">删除填报记录？</h2><button type="button" data-close aria-label="关闭删除确认">×</button></header><p>'+(row.worklogId?'将同时删除本条填报记录及 JIRA 工时，删除后无法恢复。':'将删除本条填报记录及对应草稿。')+'</p><div class="delete-record-summary"><strong>'+escapeText(row.title)+'</strong><span>'+escapeText(row.day||'待定日期')+' · '+row.hours+' h</span><span>'+escapeText(row.targetKey||row.issue||'未关联工单')+'</span></div><p class="delete-record-error" role="alert" hidden></p><footer><button type="button" data-cancel>取消</button><button type="button" class="delete-record-confirm">删除</button></footer>';
 document.body.append(dialog);dialog.showModal();dialog.querySelector('[data-cancel]').focus();
 let pending=false;
 const close=()=>{if(!pending)dialog.remove();};
 dialog.querySelector('[data-close]').onclick=close;dialog.querySelector('[data-cancel]').onclick=close;dialog.oncancel=event=>{if(pending)event.preventDefault();else dialog.remove();};
 dialog.querySelector('.delete-record-confirm').onclick=async()=>{
  pending=true;const error=dialog.querySelector('.delete-record-error');error.hidden=true;
  const buttons=dialog.querySelectorAll('button');buttons.forEach(button=>button.disabled=true);dialog.querySelector('.delete-record-confirm').textContent='删除中…';
  try{
   await call('deleteRecord',{id:row.id});noteRecords=noteRecords.filter(record=>record.id!==row.id);
   await refresh();renderHistory();dialog.remove();toast(row.worklogId?'填报记录及 JIRA 工时已删除':'填报记录已删除');
  }catch(reason){error.textContent=reason.message;error.hidden=false;}
  finally{pending=false;buttons.forEach(button=>button.disabled=false);dialog.querySelector('.delete-record-confirm').textContent='删除';}
 };
}

function history(){
 // The result drawer can refresh this page; keep the visible filters as the source of the new query.
 let period=$('[data-period][aria-pressed=true]')?.dataset.period||'week',query=$('input#search').value.trim().toLowerCase(),status=$('#resultStatus').value,range=[$('#rangeFrom').value,$('#rangeTo').value];
 const render=()=>{
  const all=snapshot.state.history || [];
  let from,to;
  if(period==='custom')[from,to]=range;
  else {
   const date=new Date(snapshot.today+'T12:00:00'),offset=(date.getDay()+6)%7+(period==='last'?7:0);
   from=new Date(date.getTime()-offset*86400000).toLocaleDateString('sv-SE');
   to=new Date(new Date(from+'T12:00:00').getTime()+6*86400000).toLocaleDateString('sv-SE');
  }
  $('#periodText').textContent=(from||'开始')+' 至 '+(to||'结束');
  const rows=all.filter(row=>(!from||row.day>=from)&&(!to||row.day<=to)).filter(row=>(status==='all'||row.status===status)&&(!query||(row.title+' '+row.issue+' '+row.targetKey).toLowerCase().includes(query)));
  $('#recordCount').textContent=rows.length+' 条';$('#recordList').replaceChildren();
  for(const day of [...new Set(rows.map(row=>row.day))].sort().reverse()){
   const total=all.filter(row=>row.day===day && row.status==='success').reduce((sum,row)=>sum+Number(row.hours||0),0);
   const failed=all.filter(row=>row.day===day && row.status!=='success').length;
   const heading=document.createElement('div');heading.className='day-heading';heading.innerHTML='<strong class="day-label">'+labelDay(day)+'</strong><span class="day-stat"><span class="registered">当日已登记 '+total+' h</span>'+(failed?'<span class="failed-stat">'+failed+' 条失败</span>':'')+'</span>';$('#recordList').append(heading);
   for(const row of rows.filter(row=>row.day===day)){
    const canRetry=row.status!=='success'&&row.retryable&&row.batchId;
    const item=document.createElement('div');item.className='record-row';item.innerHTML='<div class="record-main"><div class="item-title">'+escapeText(row.title)+'</div><div class="item-meta">'+escapeText((row.targetKey || row.issue)+(row.issueTitle?' - '+row.issueTitle:''))+' · '+escapeText(row.task)+' · '+escapeText(row.type)+'</div>'+(row.error?'<p class="failure-reason">'+escapeText(row.error)+'</p>':'')+'</div><span class="source">'+escapeText(row.source || '按天填报')+'</span><span class="hours">'+row.hours+' h</span><div class="status"><span class="status-label '+(row.status==='success'?'success':'failed')+'">'+(row.status==='success'?'已登记':'失败')+'</span></div><div class="action"><button data-edit-record '+(row.status==='uncertain'?'disabled title="请先核对提交结果"':'')+'>编辑</button><button data-record-open>'+(canRetry?'重试':'查看工单')+'</button><button class="delete-record" data-delete-record '+(row.status==='uncertain'?'disabled title="请先核对提交结果"':'')+'>删除</button></div>';
    item.querySelector('[data-delete-record]').onclick=()=>confirmDeleteRecord(row,render);
    item.querySelector('[data-edit-record]').onclick=()=>openRecordEditor({row,today:dayOffset(0),calendar,hourOptions,save:async changes=>{
     const updated=await call('updateRecord',{id:row.id,changes});
     noteRecords=noteRecords.map(record=>record.id===row.id?{...record,title:updated.title,day:updated.day,hours:updated.hours}:record);
     await refresh();render();toast(row.worklogId?'填报记录及 JIRA 工时已更新':'填报记录已更新');
    }});
    item.querySelector('[data-record-open]').onclick=safe(async()=>{
     if(canRetry){
      activeBatch=row.batchId;
      await showBatch(await call('retry',{batchId:row.batchId,itemId:row.id}),{open:true});
      await refresh();render();return;
     }
     await call('openIssue',{key:row.targetKey||row.issue});
    });$('#recordList').append(item);
   }
  }
  if(!rows.length)$('#recordList').innerHTML=emptyState({
    icon:'search',
    title:'该日期范围内没有记录',
    hint:'把日期范围放宽一些，或者换一个分类再试。'
  });
 };
 document.querySelectorAll('[data-period]').forEach(button=>button.onclick=()=>{
  period=button.dataset.period;document.querySelectorAll('[data-period]').forEach(el=>el.setAttribute('aria-pressed',String(el===button)));
  $('#rangePopover').hidden=period!=='custom';if(period!=='custom')render();
 });
 $('#applyRange').onclick=()=>{
  range=[$('#rangeFrom').value,$('#rangeTo').value];
  if(!range[0] || !range[1] || range[0]>range[1]){$('#rangeError').textContent='请选择有效的开始和结束日期';return;}
  $('#rangePopover').hidden=true;render();
 };
 $('input#search').oninput=event=>{query=event.target.value.trim().toLowerCase();render();};
 $('#resultStatus').onchange=event=>{status=event.target.value;render();};
 /* ---- 月度工时投入分析：按工时类型统计当月投入的结构与粒度 ---- */
 const analysisMonth=$('#analysisMonth'),analysisBody=$('#analysisBody'),analysisSource=$('#analysisSource'),analysisCharts=$('#analysisCharts');
 const todayText=dayOffset(0);
 if(analysisMonth && !analysisMonth.value)analysisMonth.value=todayText.slice(0,7);
 // 数据源与「工时表」同一份：该月的 JIRA 服务器工时；JIRA 没连上时才退化为本机记录（界面会标注来源）。
 const analysisEntries=month=>{
  const saved=savedMonthWorklogs(month);
  if(saved.records.length)return saved.records.map(record=>({type:displayType(record.type)||'未分类',rawType:String(record.rawType||''),hours:Number(record.hours||0),day:String(record.day||''),itemKey:String(record.itemKey||'未关联工单')}));
  return (snapshot.state.history||[]).filter(row=>row.status==='success' && String(row.day||'').startsWith(month)).map(row=>({type:displayType(row.type)||'未分类',rawType:'',hours:Number(row.hours||0),day:String(row.day||''),itemKey:String(row.targetKey||row.issue||row.title||'未关联工单')}));
 };
 const hoursText=value=>{
  const rounded=Math.round(value*10)/10;
  return (Number.isInteger(rounded)?String(rounded):rounded.toFixed(1))+' h';
 };
 const timesText=value=>(Math.round(value*10)/10).toFixed(1)+' 次';
 /* ---- AI 点评：从产品经理的岗位职责看这个月的工时分配合不合理 ---- */
 const reviewBody=$('#analysisReviewBody'),reviewMeta=$('#analysisReviewMeta'),reviewRunBtn=$('#analysisReviewRun'),reviewRunLabel=$('#analysisReviewRunLabel');
 const reviewPromptValue=()=>String((snapshot.config&&snapshot.config.reviewPrompt)||'').trim();
 const reviewRound=value=>Math.round(value*10)/10;
 let reviewState={data:null,month:'',sig:'',status:'idle',text:'',error:'',at:0};
 const reviewCacheRead=(month,sig)=>{
  try{
   const raw=window.localStorage.getItem('pm-review:'+month+':'+sig);
   if(!raw)return null;
   const parsed=JSON.parse(raw);
   return parsed&&typeof parsed.text==='string'&&parsed.text.trim()?{text:parsed.text,at:Number(parsed.at)||0}:null;
  }catch{return null;}
 };
 const reviewCacheWrite=(month,sig,value)=>{
  try{window.localStorage.setItem('pm-review:'+month+':'+sig,JSON.stringify(value));}catch{}
 };
 const reviewSignature=data=>{
  const text=JSON.stringify(data);
  let hash=0;
  for(let index=0;index<text.length;index+=1)hash=(hash*31+text.charCodeAt(index))|0;
  return (hash>>>0).toString(36);
 };
 // 发给模型的是聚合后的数字，不是原始工单标题：既能点评结构，又不把明细全抖出去
 const reviewData=(month,list,totalHours,totalCount,totalItems,fromJira)=>{
  const types=list.map(group=>{
   const perItem=group.items.size?group.count/group.items.size:group.count;
   const perEntry=group.count?group.hours/group.count:0;
   return {类型:group.type,总工时:reviewRound(group.hours),占比:Math.round(group.hours/totalHours*100)+'%',平均投入次数:reviewRound(perItem),单次工时:reviewRound(perEntry)};
  });
  const history=[];
  const parts=month.split('-').map(Number);
  for(let back=1;back<=2;back+=1){
   const stamp=new Date(Date.UTC(parts[0],parts[1]-1-back,1)).toISOString().slice(0,7);
   const rows=analysisEntries(stamp);
   if(!rows.length)continue;
   const byType=new Map();
   let sum=0;
   for(const row of rows){byType.set(row.type,(byType.get(row.type)||0)+row.hours);sum+=row.hours;}
   history.push({月份:stamp,总工时:reviewRound(sum),类型数:byType.size,占比前三:[...byType.entries()].sort((a,b)=>b[1]-a[1]).slice(0,3).map(([type,hours])=>type+' '+reviewRound(hours)+'h')});
  }
  return {月份:month,数据来源:fromJira?'JIRA 服务器工时':'本机记录',投入总工时:reviewRound(totalHours),工时类型数:list.length,填报条数:totalCount,关联工单数:totalItems,类型明细:types,历史月份:history};
 };
 const reviewTextToHtml=text=>{
  const lines=String(text).split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  const chunks=[];
  let items=[];
  const flush=()=>{
   if(!items.length)return;
   chunks.push('<ul class="ai-review-list">'+items.map(item=>'<li>'+escapeText(item)+'</li>').join('')+'</ul>');
   items=[];
  };
  for(const line of lines){
   const bullet=/^([-*•]|\d+[.、)])\s*/.test(line);
   if(bullet)items.push(line.replace(/^([-*•]|\d+[.、)])\s*/,''));
   else{flush();chunks.push('<p>'+escapeText(line)+'</p>');}
  }
  flush();
  return chunks.join('');
 };
 const reviewPaint=()=>{
  if(!reviewBody)return;
  const state=reviewState;
  if(state.status==='loading')reviewBody.innerHTML='<p class="ai-review-hint is-loading">正在按产品经理的职责，读这个月的工时结构…</p>';
  else if(state.status==='error')reviewBody.innerHTML='<p class="ai-review-error">'+escapeText(state.error||'点评失败，请重试')+'</p>';
  else if(state.status==='ready'&&state.text)reviewBody.innerHTML='<div class="ai-review-text">'+reviewTextToHtml(state.text)+'</div>';
  else reviewBody.innerHTML='<p class="ai-review-hint">让 AI 从产品经理的岗位职责出发，判断这个月的工时分配合不合理，并给出改进建议。</p>';
  if(reviewMeta)reviewMeta.textContent=state.status==='ready'&&state.at?'生成于 '+new Date(state.at).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
  if(reviewRunBtn)reviewRunBtn.disabled=state.status==='loading';
  if(reviewRunLabel)reviewRunLabel.textContent=state.status==='loading'?'分析中…':(state.status==='ready'?'重新点评':'AI 点评');
 };
 const renderReview=(month,list,totalHours,totalCount,totalItems,fromJira)=>{
  if(!reviewBody)return;
  const data=reviewData(month,list,totalHours,totalCount,totalItems,fromJira);
  const sig=reviewSignature(data);
  // 同一个月的同一份数据不重画，切回来时不会把已经生成的点评刷掉
  if(reviewState.month===month&&reviewState.sig===sig){reviewPaint();return;}
  reviewState={data,month,sig,status:'idle',text:'',error:'',at:0};
  const cached=reviewCacheRead(month,sig);
  if(cached){reviewState.status='ready';reviewState.text=cached.text;reviewState.at=cached.at;}
  reviewPaint();
 };
 const renderReviewBlank=month=>{
  if(!reviewBody)return;
  reviewState={data:null,month,sig:'',status:'idle',text:'',error:'',at:0};
  reviewBody.innerHTML='<p class="ai-review-hint">'+escapeText(month.replace('-',' 年 ')+' 月还没有工时数据，先填这个月的工时再看点评。')+'</p>';
  if(reviewMeta)reviewMeta.textContent='';
  if(reviewRunBtn)reviewRunBtn.disabled=true;
  if(reviewRunLabel)reviewRunLabel.textContent='AI 点评';
 };
 const runReview=async()=>{
  if(!reviewBody||reviewState.status==='loading')return;
  if(!reviewState.data){toast('这个月还没有工时数据，先填工时再点评');return;}
  if(!snapshot.config||!snapshot.config.agent){
   reviewState.status='error';
   reviewState.error='还没有配置模型服务（Agent）。到「连接与配置 → Agent 引擎」里选一个并保存，之后就能在这里点评了。';
   reviewPaint();
   return;
  }
  reviewState.status='loading';reviewState.error='';reviewPaint();
  try{
   const result=await call('aiReview',{instruction:reviewPromptValue(),data:reviewState.data,context:{今天:todayText}});
   reviewState.status='ready';
   reviewState.text=String(result.review||'');
   reviewState.at=Date.now();
   reviewCacheWrite(reviewState.month,reviewState.sig,{text:reviewState.text,at:reviewState.at});
  }catch(error){
   reviewState.status='error';
   reviewState.error=error.message||'点评失败，请重试';
  }
  reviewPaint();
 };
 // 齿轮：只改「这一块的额外要求」，防编造等硬约束在 agent.js 里，改不掉也漏不掉
 const askReviewPrompt=()=>{
  if(document.querySelector('.ai-review-modal'))return;
  const overlay=document.createElement('div');
  overlay.className='ai-review-modal';
  overlay.innerHTML='<div class="ai-review-dialog" role="dialog" aria-modal="true" aria-label="点评提示词">'
   +'<header><h3>AI 点评的提示词</h3><button type="button" class="ai-review-close" aria-label="关闭">×</button></header>'
   +'<p class="ai-review-dialog-hint">这里写的要求会拼在内置要求之前发给模型；留空就用内置的默认要求。程序侧的约束（只引用真实数字、不编造）无法通过这里改掉。</p>'
   +'<textarea id="aiReviewPromptText" spellcheck="false" placeholder="例如：按「需求洞察 / 方案设计 / 研发协同 / 上线复盘 / 客户支持」五块分别打分，并指出最该压缩的一块。"></textarea>'
   +'<footer><button type="button" class="ai-review-ghost" data-review-reset>恢复默认</button><span class="ai-review-spacer"></span><button type="button" class="ai-review-ghost" data-review-cancel>取消</button><button type="button" class="ai-review-primary" data-review-save>保存</button></footer>'
   +'</div>';
  document.body.append(overlay);
  const area=overlay.querySelector('#aiReviewPromptText');
  area.value=reviewPromptValue();
  const close=()=>overlay.remove();
  overlay.querySelector('.ai-review-close').onclick=close;
  overlay.querySelector('[data-review-cancel]').onclick=close;
  overlay.onclick=event=>{if(event.target===overlay)close();};
  overlay.querySelector('[data-review-reset]').onclick=()=>{area.value='';area.focus();};
  overlay.querySelector('[data-review-save]').onclick=async event=>{
   const button=event.currentTarget;
   button.disabled=true;button.textContent='保存中…';
   try{
    const result=await call('saveReviewPrompt',{prompt:area.value});
    if(snapshot.config)snapshot.config.reviewPrompt=result&&typeof result.prompt==='string'?result.prompt:'';
    // 提示词改了，之前缓存的点评就不算数：清掉这一条，下次点按钮重新生成
    try{if(reviewState.month&&reviewState.sig)window.localStorage.removeItem('pm-review:'+reviewState.month+':'+reviewState.sig);}catch{}
    if(reviewState.status==='ready'){reviewState.status='idle';reviewState.text='';reviewState.at=0;reviewPaint();}
    toast('点评提示词已保存');
    close();
   }catch(error){
    button.disabled=false;button.textContent='保存';
    toast(error.message||'保存失败');
   }
  };
  area.focus();
 };
 document.addEventListener('click',event=>{
  const target=event.target instanceof Element?event.target:null;
  if(!target)return;
  if(target.closest('#analysisReviewRun')){runReview();return;}
  if(target.closest('#analysisReviewPrompt')){askReviewPrompt();}
 });
 const renderAnalysis=()=>{
  if(!analysisMonth || !analysisBody || !analysisBody.isConnected)return;
  const month=analysisMonth.value||todayText.slice(0,7);
  const saved=savedMonthWorklogs(month);
  const fromJira=saved.records.length>0;
  const sync=monthSyncState.get(month);
  const syncing=sync?.status==='syncing';
  const entries=analysisEntries(month);
  const total=entries.reduce((sum,entry)=>sum+entry.hours,0);
  if(analysisSource){
   if(fromJira){
    // 本机显示成功、但服务器上已经查不到的记录（多在 JIRA 侧被删过），如实提示，不混进统计
    const jiraIds=new Set(saved.records.map(record=>String(record.id)));
    const orphan=(snapshot.state.history||[]).filter(row=>row.status==='success' && row.worklogId && String(row.day||'').startsWith(month) && !jiraIds.has(String(row.worklogId))).length;
    analysisSource.textContent='数据来源：JIRA 服务器工时 '+saved.records.length+' 条 / '+hoursText(total)+'（与工时表同一份）'+(orphan?' · 本机另有 '+orphan+' 条已登记记录 JIRA 上已不存在，未计入':'');
   }
   else if(syncing)analysisSource.textContent='正在从 JIRA 读取 '+month+' 的工时…';
   else if(sync?.fetched)analysisSource.textContent='数据来源：JIRA 服务器工时 0 条（该月没有登记工时'+(entries.length?'，下表为本机记录':'')+'）';
   else analysisSource.textContent='数据来源：本机记录'+((sync&&sync.message)?'（JIRA 未连上：'+sync.message+'）':'（该月还没有同步过服务器工时）');
  }
  // 没有该月的服务器工时就去取一次；失败后不再自动重试，切月份或刷新工时表可重新触发。
  if(!fromJira && !syncing && !monthSyncState.has(month))syncMonthWorklogs(month).catch(()=>{});
  if(!entries.length){
   analysisBody.innerHTML='<p class="analysis-empty">'+(syncing?'正在读取 '+month.replace('-',' 年 ')+' 月工时…':month.replace('-',' 年 ')+' 月还没有工时数据。')+'</p>';
   if(analysisCharts)analysisCharts.innerHTML='';
   renderReviewBlank(month);
   return;
  }
  const groups=new Map();
  for(const entry of entries){
   const group=groups.get(entry.type) || {type:entry.type,hours:0,count:0,items:new Set(),rawTypes:new Set()};
   group.hours+=entry.hours;group.count+=1;group.items.add(entry.itemKey);
   if(entry.rawType && entry.rawType!==entry.type)group.rawTypes.add(entry.rawType);
   groups.set(entry.type,group);
  }
  const list=[...groups.values()].sort((a,b)=>b.hours-a.hours);
  const totalHours=list.reduce((sum,group)=>sum+group.hours,0);
  const totalCount=list.reduce((sum,group)=>sum+group.count,0);
  const totalItems=list.reduce((sum,group)=>sum+group.items.size,0);
  analysisBody.innerHTML=list.map(group=>{
   const perItem=group.items.size?group.count/group.items.size:group.count;
   const perEntry=group.count?group.hours/group.count:0;
   const share=totalHours?(group.hours/totalHours*100):0;
   const legacy=group.rawTypes&&group.rawTypes.size?' title="JIRA 里的原始值是：'+escapeText([...group.rawTypes].join('、'))+'"':'';
   return '<div class="analysis-row" role="row">'
    +'<span class="analysis-type"'+legacy+'>'+escapeText(group.type)+'</span>'
    +'<span class="analysis-cell"><strong class="analysis-value">'+hoursText(group.hours)+'</strong><span class="analysis-share">'+Math.round(share)+'%</span><span class="analysis-bar"><i style="width:'+Math.min(100,Math.round(share))+'%"></i></span></span>'
    +'<span class="analysis-cell analysis-value">'+timesText(perItem)+'</span>'
    +'<span class="analysis-cell analysis-value">'+hoursText(perEntry)+'</span>'
    +'</div>';
  }).join('')
  +'<div class="analysis-row analysis-row--total" role="row">'
  +'<span class="analysis-type">合计 '+list.length+' 类</span>'
  +'<span class="analysis-cell analysis-value">'+hoursText(totalHours)+'</span>'
  +'<span class="analysis-cell analysis-value">'+timesText(totalItems?totalCount/totalItems:0)+'</span>'
  +'<span class="analysis-cell analysis-value">'+hoursText(totalCount?totalHours/totalCount:0)+'</span>'
  +'</div>';
  if(analysisCharts){
   analysisCharts.innerHTML=renderCharts(month);
   analysisCharts.dataset.month=month;
   analysisChartsRef=analysisCharts;
  }
   renderReview(month,list,totalHours,totalCount,totalItems,fromJira);
 };
 /* ---- 四张图：占比饼图 / 工单直方图 / 四象限气泡图 / 每日堆叠时序（纯手写 SVG，不引第三方库） ---- */
 let analysisChartsRef=null,chartResizeTimer=0;
 // 窗口宽度变了必须重画：viewBox 是按当时像素宽算的，不重画就被整体缩放，字会被拉粗
 window.addEventListener('resize',()=>{
  const node=analysisChartsRef;
  if(!node||!node.isConnected)return;
  clearTimeout(chartResizeTimer);
  chartResizeTimer=setTimeout(()=>{
   if(node.isConnected)node.innerHTML=renderCharts(node.dataset.month||'');
  },160);
 });
 // 同一工时类型在三张图里必须是同一个颜色：按类型名取色，换月份也不变
 const CHART_PALETTE=['#5b8ff9','#5ad8a6','#f6bd16','#e8684a','#6dc8ec','#9270ca','#ff9d4d','#269a99','#ff99c3','#a0a7b4'];
 const CHART_TYPE_ORDER=['日常综合','概要设计','传达与答疑','需求调研','需求分析','概要与规格评审','产品及ui验收','规格撰写','4.0应用开发','产品知识输出','系统分析及用例评审','需求分析评审','ui评审','UI设计','素材设计','平面设计','其他设计','竞品分析','分享与学习','团队管理','项目管理','售前及实施支持','出差旅途','请假'];
 const chartColor=type=>{
  const index=CHART_TYPE_ORDER.indexOf(String(type));
  if(index>=0)return CHART_PALETTE[index%CHART_PALETTE.length];
  let hash=0;
  for(const char of String(type))hash=(hash*31+(char.codePointAt(0)||0))%9973;
  return CHART_PALETTE[hash%CHART_PALETTE.length];
 };
 // 轴上限贴着数据取整，别留一大截空白
 const niceTop=(max,steps)=>{
  if(!(max>0))return steps;
  const rough=max*1.06/steps;
  const magnitude=Math.pow(10,Math.floor(Math.log10(rough)));
  const ratio=rough/magnitude;
  const table=[1,1.5,2,2.5,3,4,5,6,8,10];
  const step=(table.find(value=>ratio<=value)||10)*magnitude;
  return Math.round(step*steps*1000)/1000;
 };
 const shortNumber=value=>String(Math.round(value*10)/10);
 // 类别名过长时拆两行（优先断在 及/与/和 之后，或英文词前）
 // 类目名换行：每行最多 4 个字，行数均衡，优先断在 及/与/和、标点后，或英文与汉字之间
 const splitLabel=(text,maxPerLine=4)=>{
  const value=String(text);
  if(value.length<=maxPerLine)return [value];
  const lineCount=Math.ceil(value.length/maxPerLine);
  const target=Math.ceil(value.length/lineCount);
  const lines=[];
  let rest=value;
  while(rest.length>target){
   let cut=0;
   const latinRun=/^[a-zA-Z0-9.]+/.exec(rest);
   if(latinRun&&latinRun[0].length>=2&&latinRun[0].length<=maxPerLine&&latinRun[0].length<rest.length){
    cut=latinRun[0].length;
   }
   if(!cut){
    for(const index of [maxPerLine,target,target-1,target+1]){
     if(index<2||index>=rest.length)continue;
     if(/^[a-zA-Z0-9]/.test(rest[index])&&/[\u4e00-\u9fa5]/.test(rest[index-1])){cut=index;break;}
     if('及与和、，'.includes(rest[index-1])){cut=index;break;}
    }
   }
   if(!cut)cut=rest.length-maxPerLine>=2?maxPerLine:Math.ceil(rest.length/2);
   lines.push(rest.slice(0,cut));
   rest=rest.slice(cut);
  }
  if(rest)lines.push(rest);
  return lines;
 };
 // 同一侧的标签按最小间距摊开；先夹进可用区间再摊，避免夹回来的标签又叠在一起
 const spreadLabels=(list,min,max,gap)=>{
  if(!list.length)return;
  for(const item of list)item.y=Math.min(max,Math.max(min,item.y));
  list.sort((a,b)=>a.y-b.y);
  const usable=Math.max(0,max-min);
  const step=Math.min(gap,list.length>1?usable/(list.length-1):gap);
  for(let index=1;index<list.length;index+=1)list[index].y=Math.max(list[index].y,list[index-1].y+step);
  const overflow=list[list.length-1].y-max;
  if(overflow>0){
   for(const item of list)item.y-=overflow;
   for(let index=list.length-2;index>=0;index-=1)list[index].y=Math.min(list[index].y,list[index+1].y-step);
  }
  const underflow=min-list[0].y;
  if(underflow>0)for(const item of list)item.y+=underflow;
 };
 const chartCard=(title,caption,inner,wide)=>'<figure class="chart-card'+(wide?' chart-card--wide':'')+'">'
  +'<figcaption><strong>'+escapeText(title)+'</strong>'+(caption?'<span>'+escapeText(caption)+'</span>':'')+'</figcaption>'
  +'<svg viewBox="0 0 '+inner.w+' '+inner.h+'" class="chart-svg" role="img" aria-label="'+escapeText(title)+'">'+inner.body+'</svg>'
  +'</figure>';
 // 按容器实际像素宽画图：viewBox 和真实宽度一致，文字才不会被放大成"加粗"
 const chartBox=()=>{
  const gridWidth=analysisCharts?analysisCharts.clientWidth:0;
  const usable=Math.max(320,gridWidth-32-16);
  if(gridWidth>=900){
   // 第一行两列：饼图 45% / 直方图 55%（16 是两列之间的间距）
   const inner=usable-16;
   return {pie:Math.round(inner*0.45),histo:Math.round(inner*0.55),full:Math.round(usable)};
  }
  return {pie:Math.round(usable),histo:Math.round(usable),full:Math.round(usable)};
 };
 const renderCharts=month=>{
  const groups=[...groupStats()].sort((a,b)=>b.hours-a.hours);
  if(!groups.length)return '';
  const [year,monthNumber]=month.split('-').map(Number);
  const totalHours=groups.reduce((sum,group)=>sum+group.hours,0);
  const box=chartBox();

  // ① 当月工时占比饼图（类型维度：先看结构；扇区标签 = 名称 + 占比，引导线自动错开高度）
  const pieCard=(()=>{
   const W=box.pie,H=344;
   const cx=W/2,cy=H/2-2,R=Math.min(W/2-88,H/2-66);
   let angle=-Math.PI/2;
   const slices=groups.map(group=>{
    const value=totalHours?group.hours/totalHours:0;
    const start=angle,end=angle+value*Math.PI*2;
    angle=end;
    return {group,value,start,end,mid:(start+end)/2};
   });
   const pointOf=(radius,theta)=>[cx+Math.cos(theta)*radius,cy+Math.sin(theta)*radius];
   let body='';
   const inner=R*0.56;
   for(const slice of slices){
    const color=chartColor(slice.group.type);
    const [x1,y1]=pointOf(R,slice.start);
    const [x2,y2]=pointOf(R,slice.end);
    const [x3,y3]=pointOf(inner,slice.end);
    const [x4,y4]=pointOf(inner,slice.start);
    const large=(slice.end-slice.start)>Math.PI?1:0;
    body+='<path class="c-pie" d="M'+x1.toFixed(1)+' '+y1.toFixed(1)
     +' A'+R+' '+R+' 0 '+large+' 1 '+x2.toFixed(1)+' '+y2.toFixed(1)
     +' L'+x3.toFixed(1)+' '+y3.toFixed(1)
     +' A'+inner+' '+inner+' 0 '+large+' 0 '+x4.toFixed(1)+' '+y4.toFixed(1)
     +' Z" fill="'+color+'"/>';
   }
   const FORCE_LABELS=0.04;
   const labels=slices.filter(slice=>slice.value>=FORCE_LABELS).map(slice=>{
    const [ex,ey]=pointOf(R+1.5,slice.mid);
    return {slice,ex,ey,y:ey,side:Math.cos(slice.mid)>=0?1:-1,percent:Math.round(slice.value*100)};
   });
   for(const side of [1,-1])spreadLabels(labels.filter(label=>label.side===side),18,H-74,20);
   for(const label of labels){
    const elbowX=cx+label.side*(R+16);
    const textX=cx+label.side*(R+22);
    body+='<polyline class="c-pie-line" points="'+label.ex.toFixed(1)+','+label.ey.toFixed(1)+' '+elbowX.toFixed(1)+','+label.y.toFixed(1)+' '+textX.toFixed(1)+','+label.y.toFixed(1)+'"/>'
     +'<text class="c-pie-label" x="'+textX.toFixed(1)+'" y="'+label.y.toFixed(1)+'" dy="3.5" text-anchor="'+(label.side>0?'start':'end')+'">'
     +escapeText(label.slice.group.type)+'<tspan class="c-pie-percent" dx="4">'+label.percent+'%</tspan></text>';
   }
   body+='<text class="c-pie-center" x="'+cx+'" y="'+(cy-6)+'" text-anchor="middle"><tspan class="c-pie-center-num">'+shortNumber(totalHours)+'</tspan><tspan class="c-pie-center-unit" dx="3">h</tspan></text>'
    +'<text class="c-pie-center-label" x="'+cx+'" y="'+(cy+14)+'" text-anchor="middle">合计 · '+groups.length+' 类</text>';
   const small=slices.filter(slice=>slice.value<FORCE_LABELS);
   if(small.length){
    const head='其余 '+small.length+' 类 '+Math.round(small.reduce((sum,slice)=>sum+slice.value,0)*100)+'%：';
    const items=small.map(slice=>slice.group.type+' '+Math.round(slice.value*100)+'%');
    const lines=[];
    let current=head;
    for(const item of items){
     const candidate=current===head?head+item:current+' · '+item;
     if(candidate.length>Math.round((W-40)/10.5)&&current!==head){
      lines.push(current);
      current=item;
     }else{
      current=candidate;
     }
    }
    lines.push(current);
    lines.forEach((line,index)=>{
     body+='<text class="c-pie-footnote" x="'+(W/2)+'" y="'+(H-12-(lines.length-1-index)*13)+'" text-anchor="middle">'+escapeText(line)+'</text>';
    });
   }
   return chartCard(year+' 年 '+monthNumber+' 月工时占比分布','图注：直观展示本月工时结构重心',{w:W,h:H,body});
  })();

   // ③ 四象限气泡图：横轴平均投入次数、纵轴平均投入工时，气泡大小 = 该类型投入总工时
   const quadrantCard=(()=>{
    const W=box.full,H=404,padL=62,padR=26,padT=52,padB=52;
    const plotW=W-padL-padR,plotH=H-padT-padB,base=padT+plotH;
    const countTop=niceTop(Math.max(...groups.map(group=>group.perItem),1),4);
    const hoursTop=niceTop(Math.max(...groups.map(group=>group.perEntry),1),4);
    const maxHours=Math.max(...groups.map(group=>group.hours),1);
    const xOf=value=>padL+(value/countTop)*plotW;
    const yOf=value=>base-(value/hoursTop)*plotH;
    // 半径按面积映射（开平方），最大 19px、最小 7.5px，小类型也点得着
    const radiusOf=hours=>7.5+12.5*Math.sqrt(Math.max(0,hours)/maxHours);
    const median=values=>{
     const sorted=[...values].sort((a,b)=>a-b);
     const middle=Math.floor(sorted.length/2);
     return sorted.length%2?sorted[middle]:(sorted[middle-1]+sorted[middle])/2;
    };
    const midX=median(groups.map(group=>group.perItem));
    const midY=median(groups.map(group=>group.perEntry));
    let body='';
    for(let step=0;step<=4;step+=1){
     const y=yOf(hoursTop/4*step).toFixed(1);
     body+='<line class="c-grid" x1="'+padL+'" y1="'+y+'" x2="'+(W-padR)+'" y2="'+y+'"/>'
      +'<text class="c-axis-num" x="'+(padL-7)+'" y="'+y+'" dy="3.5" text-anchor="end">'+shortNumber(hoursTop/4*step)+'</text>';
     if(step){
      const x=(padL+plotW/4*step).toFixed(1);
      body+='<text class="c-axis-num" x="'+x+'" y="'+(base+15)+'" text-anchor="middle">'+shortNumber(countTop/4*step)+'</text>';
     }
    }
    body+='<text class="c-axis-title" x="'+padL+'" y="13" text-anchor="start">平均投入工时（h）</text>'
     +'<text class="c-axis-title" x="'+(W-padR)+'" y="13" text-anchor="end">气泡大小 = 该类型投入总工时</text>'
     +'<text class="c-axis-title" x="'+(padL+plotW/2)+'" y="'+(base+34)+'" text-anchor="middle">平均投入次数（次）</text>'
     +'<line class="c-quad-line" x1="'+xOf(midX).toFixed(1)+'" y1="'+padT+'" x2="'+xOf(midX).toFixed(1)+'" y2="'+base+'"/>'
     +'<line class="c-quad-line" x1="'+padL+'" y1="'+yOf(midY).toFixed(1)+'" x2="'+(W-padR)+'" y2="'+yOf(midY).toFixed(1)+'"/>';
    // 坐标几乎重合的类型稍微错开，否则大圆完全盖住小圆
    const points=[];
    const occupied=new Map();
    for(const group of groups){
     let x=xOf(group.perItem),y=yOf(group.perEntry);
     const key=Math.round(x/12)+':'+Math.round(y/12);
     const count=occupied.get(key)||0;
     occupied.set(key,count+1);
     if(count){x+=10*count;y-=8*count;}
     points.push({group,x,y,r:radiusOf(group.hours)});
    }
    // 大圆先画，小圆压在上面，重叠关系才看得清
    [...points].sort((a,b)=>b.r-a.r).forEach(point=>{
     body+='<circle class="c-bubble" cx="'+point.x.toFixed(1)+'" cy="'+point.y.toFixed(1)+'" r="'+point.r.toFixed(1)+'" fill="'+chartColor(point.group.type)+'"><title>'+escapeText(point.group.type+' · '+shortNumber(point.group.hours)+' h · '+shortNumber(point.group.perItem)+' 次 · '+shortNumber(point.group.perEntry)+' h/次')+'</title></circle>';
    });
    // 标签放在圆的右侧（右边放不下就放左侧），只和横向真的重叠的标签互斥
    const labels=points.map((point,index)=>{
     const name=String(point.group.type);
     const width=name.length*12+6;
     const gap=point.r+6;
     const toRight=point.x+gap+width<=W-padR-2;
     const anchorX=toRight?point.x+gap:point.x-gap;
     const left=toRight?anchorX:anchorX-width;
     return {point,name,width,anchor:toRight?'start':'end',x:anchorX,y:point.y,left,right:left+width,index};
    });
    const STEP=16,TOP=padT+6,BOTTOM=base-5;
    labels.sort((a,b)=>a.y-b.y||a.index-b.index);
    const placed=[];
    for(const label of labels){
     let y=label.point.y;
     for(let round=0;round<labels.length;round+=1){
      let bumped=false;
      for(const other of placed){
       if(other.right<=label.left-8||other.left>=label.right+8)continue;
       if(Math.abs(other.y-y)<STEP){y=other.y+STEP;bumped=true;}
      }
      if(!bumped)break;
     }
     label.y=Math.min(BOTTOM,Math.max(TOP,y));
     placed.push(label);
    }
    for(const label of labels){
     if(Math.abs(label.y-label.point.y)>6){
      const edgeX=label.anchor==='start'?label.x-4:label.x+4;
      body+='<line class="c-point-leader" x1="'+label.point.x.toFixed(1)+'" y1="'+label.point.y.toFixed(1)+'" x2="'+edgeX.toFixed(1)+'" y2="'+label.y.toFixed(1)+'"/>';
     }
     body+='<text class="c-point-label" x="'+label.x.toFixed(1)+'" y="'+label.y.toFixed(1)+'" dy="3.5" text-anchor="'+label.anchor+'">'+escapeText(label.name)+'</text>';
    }
    body+='<text class="c-quad-note" x="'+(padL+2)+'" y="'+(padT-14)+'">② 低次数 · 长时：深度方案设计工作</text>'
     +'<text class="c-quad-note" x="'+(W-padR-2)+'" y="'+(padT-14)+'" text-anchor="end">④ 高次数 · 长时：高消耗沟通对齐工作</text>'
     +'<text class="c-quad-note" x="'+(padL+2)+'" y="'+(base+34)+'">③ 低次数 · 短时：简短评审验收类工作</text>'
     +'<text class="c-quad-note" x="'+(W-padR-2)+'" y="'+(base+34)+'" text-anchor="end">① 高次数 · 短时：碎片化协同事务</text>';
    return chartCard('工时类型四象限气泡图','图注：通过象限区分工作类型，定位碎片化打断风险',{w:W,h:H,body},true);
   })();

  // ② 工单单次工时分布直方图：看时间是被短工单切碎的，还是拿到了整块窗口
  const histogramCard=(()=>{
   const W=box.histo,H=344,padL=42,padR=18,padT=46,padB=66;
   const plotW=W-padL-padR,plotH=H-padT-padB,base=padT+plotH;
   const rows=entriesOf(month);
   // 分箱按「含上限」：0.5 落在第一箱，1 落在第二箱，避免刚好整点的工时跑到下一档
   const bins=[
    {name:'≤0.5h',tone:'frag',test:hours=>hours<=0.5},
    {name:'0.5–1h',tone:'frag',test:hours=>hours<=1},
    {name:'1–2h',tone:'mid',test:hours=>hours<=2},
    {name:'2–4h',tone:'deep',test:hours=>hours<=4},
    {name:'>4h',tone:'deep',test:()=>true}
   ].map(bin=>({...bin,count:0,hours:0}));
   for(const row of rows){
    const bin=bins.find(candidate=>candidate.test(row.hours));
    bin.count+=1;bin.hours+=row.hours;
   }
   const totalCount=rows.length;
   const countTop=niceTop(Math.max(...bins.map(bin=>bin.count),1),4);
   const slot=plotW/bins.length,barWidth=Math.min(52,slot*0.52);
   const yOf=value=>base-(value/countTop)*plotH;
   const tone={frag:'#f6bd16',mid:'#6dc8ec',deep:'#5b8ff9'};
   let body='';
   for(let step=0;step<=4;step+=1){
    const y=yOf(countTop/4*step).toFixed(1);
    body+='<line class="c-grid" x1="'+padL+'" y1="'+y+'" x2="'+(W-padR)+'" y2="'+y+'"/>'
     +'<text class="c-axis-num" x="'+(padL-7)+'" y="'+y+'" dy="3.5" text-anchor="end">'+shortNumber(countTop/4*step)+'</text>';
   }
   body+='<text class="c-axis-title" x="'+padL+'" y="13" text-anchor="start">工单数（条）</text>'
    +'<text class="c-axis-title" x="'+(W-padR)+'" y="13" text-anchor="end">每箱下方为该档合计工时</text>'
    +'<line class="c-baseline" x1="'+padL+'" y1="'+base+'" x2="'+(W-padR)+'" y2="'+base+'"/>';
   bins.forEach((bin,index)=>{
    const center=padL+slot*index+slot/2;
    const y=yOf(bin.count);
    const height=Math.max(2,base-y);
    const percent=totalCount?Math.round(bin.count/totalCount*100):0;
    body+='<rect class="c-bar" x="'+(center-barWidth/2).toFixed(1)+'" y="'+y.toFixed(1)+'" width="'+barWidth.toFixed(1)+'" height="'+height.toFixed(1)+'" rx="3" fill="'+tone[bin.tone]+'"/>'
     +'<text class="c-value" x="'+center.toFixed(1)+'" y="'+(y-7).toFixed(1)+'" text-anchor="middle">'+bin.count+' 条</text>'
     +'<text class="c-tick c-tick--cat" x="'+center.toFixed(1)+'" y="'+(base+16).toFixed(1)+'" text-anchor="middle">'+escapeText(bin.name)+'</text>'
     +'<text class="c-tick" x="'+center.toFixed(1)+'" y="'+(base+30).toFixed(1)+'" text-anchor="middle">'+shortNumber(bin.hours)+' h · '+percent+'%</text>';
   });
   const fragCount=bins[0].count+bins[1].count;
   const deepCount=bins[3].count+bins[4].count;
   const sorted=[...rows].map(row=>row.hours).sort((a,b)=>a-b);
   const median=sorted.length?(sorted.length%2?sorted[(sorted.length-1)/2]:(sorted[sorted.length/2-1]+sorted[sorted.length/2])/2):0;
   const average=totalCount?rows.reduce((sum,row)=>sum+row.hours,0)/totalCount:0;
   const foot='≤1h 碎片 '+fragCount+' 条（'+(totalCount?Math.round(fragCount/totalCount*100):0)+'%）· >2h 整块 '+deepCount+' 条（'+(totalCount?Math.round(deepCount/totalCount*100):0)+'%）· 中位 '+shortNumber(median)+' h · 平均 '+shortNumber(average)+' h';
   body+='<text class="c-pie-footnote" x="'+(W/2)+'" y="'+(H-12)+'" text-anchor="middle">'+escapeText(foot)+'</text>';
   return chartCard('工单单次工时分布','图注：左边是被切碎的时间，右边是整块窗口',{w:W,h:H,body});
  })();

  // ④ 每日堆叠时序图：深度工作 vs 协同碎片，看打断有没有时间规律
  const timelineCard=(()=>{
   const W=box.full,H=330,padL=42,padR=18,padT=48,padB=46;
   const plotW=W-padL-padR,plotH=H-padT-padB,base=padT+plotH;
   const [timelineYear,timelineMonth]=month.split('-').map(Number);
   const dayCount=new Date(timelineYear,timelineMonth,0).getDate();
   const DEEP=new Set(['需求调研','需求分析','需求分析评审','概要设计','概要与规格评审','规格撰写','系统分析及用例评审','ui评审','UI设计','素材设计','平面设计','其他设计','竞品分析','4.0应用开发','产品知识输出','分享与学习']);
   const FRAG=new Set(['传达与答疑','日常综合','售前及实施支持','实施支持','工单及线上问题处理','团队管理','项目管理']);
   const days=Array.from({length:dayCount},(_,index)=>({day:index+1,deep:0,frag:0,other:0}));
   for(const row of entriesOf(month)){
    const day=Number(String(row.day||'').slice(8,10));
    if(!(day>=1&&day<=dayCount))continue;
    const slot=days[day-1];
    const type=String(row.type);
    if(DEEP.has(type))slot.deep+=row.hours;
    else if(FRAG.has(type))slot.frag+=row.hours;
    else slot.other+=row.hours;
   }
   const dayTotal=slot=>slot.deep+slot.frag+slot.other;
   const top=niceTop(Math.max(...days.map(dayTotal),1),4);
   const slotWidth=plotW/dayCount;
   const barWidth=Math.min(18,slotWidth*0.6);
   const xOf=day=>padL+slotWidth*(day-0.5);
   const yOf=value=>base-(value/top)*plotH;
   const tone={deep:'#5b8ff9',frag:'#f6bd16',other:'#a0a7b4'};
   let body='';
   // 周末底纹：先画在柱子下面，深灰浅色，不抢数据
   for(const slot of days){
    const weekday=new Date(timelineYear,timelineMonth-1,slot.day).getDay();
    if(weekday===0||weekday===6){
     body+='<rect class="c-day-off" x="'+(padL+slotWidth*(slot.day-1)).toFixed(1)+'" y="'+padT+'" width="'+slotWidth.toFixed(1)+'" height="'+plotH+'"/>';
    }
   }
   for(let step=0;step<=4;step+=1){
    const y=yOf(top/4*step).toFixed(1);
    body+='<line class="c-grid" x1="'+padL+'" y1="'+y+'" x2="'+(W-padR)+'" y2="'+y+'"/>'
     +'<text class="c-axis-num" x="'+(padL-7)+'" y="'+y+'" dy="3.5" text-anchor="end">'+shortNumber(top/4*step)+'</text>';
   }
   const peak=days.reduce((best,slot)=>dayTotal(slot)>dayTotal(best)?slot:best,days[0]);
   body+='<text class="c-axis-title" x="'+padL+'" y="13" text-anchor="start">小时 / 天</text>'
    +'<text class="c-axis-title" x="'+(W-padR)+'" y="13" text-anchor="end">峰值 '+(timelineMonth)+'/'+peak.day+' · '+shortNumber(dayTotal(peak))+' h</text>'
    +'<rect class="c-legend-swatch" x="'+padL+'" y="22" width="8" height="8" rx="2" fill="'+tone.deep+'"/>'
    +'<text class="c-legend-text" x="'+(padL+12)+'" y="29">深度工作</text>'
    +'<rect class="c-legend-swatch" x="'+(padL+72)+'" y="22" width="8" height="8" rx="2" fill="'+tone.frag+'"/>'
    +'<text class="c-legend-text" x="'+(padL+84)+'" y="29">协同碎片</text>'
    +'<rect class="c-legend-swatch" x="'+(padL+144)+'" y="22" width="8" height="8" rx="2" fill="'+tone.other+'"/>'
    +'<text class="c-legend-text" x="'+(padL+156)+'" y="29">其他</text>'
    +'<line class="c-baseline" x1="'+padL+'" y1="'+base+'" x2="'+(W-padR)+'" y2="'+base+'"/>';
   for(const slot of days){
    const center=xOf(slot.day);
    const layers=[['deep',slot.deep],['frag',slot.frag],['other',slot.other]];
    let cursor=base;
    const parts=layers.map(([key,value])=>{
     if(!value)return '';
     const height=(value/top)*plotH;
     cursor-=height;
     return '<rect class="c-bar" x="'+(center-barWidth/2).toFixed(1)+'" y="'+cursor.toFixed(1)+'" width="'+barWidth.toFixed(1)+'" height="'+height.toFixed(1)+'" rx="1.5" fill="'+tone[key]+'"><title>'+escapeText(timelineMonth+'/'+slot.day+' · 深度 '+shortNumber(slot.deep)+'h · 碎片 '+shortNumber(slot.frag)+'h · 其他 '+shortNumber(slot.other)+'h')+'</title></rect>';
    }).join('');
    body+=parts;
    // 只给最高的一天标数字，避免每天上方都挂一个数字
    if(slot.day===peak.day&&dayTotal(slot))body+='<text class="c-value" x="'+center.toFixed(1)+'" y="'+(yOf(dayTotal(slot))-6).toFixed(1)+'" text-anchor="middle">'+shortNumber(dayTotal(slot))+' h</text>';
   }
   const tickStep=dayCount>26?1:1;
   for(const slot of days){
    if(slot.day%tickStep)continue;
    body+='<text class="c-tick" x="'+xOf(slot.day).toFixed(1)+'" y="'+(base+16)+'" text-anchor="middle">'+slot.day+'</text>';
   }
   // 打断统计：碎片压过深度的天数 + 连续没有深度的最长天数
   const fragDays=days.filter(slot=>slot.frag>slot.deep&&dayTotal(slot)>0).length;
   let longest=0,run=0;
   for(const slot of days){
    if(dayTotal(slot)>0&&slot.deep===0){run+=1;longest=Math.max(longest,run);}
    else if(dayTotal(slot)>0)run=0;
   }
   const foot='碎片压过深度 '+fragDays+' 天 · 连续完全没有深度工作最长 '+longest+' 天';
   body+='<text class="c-pie-footnote" x="'+(W/2)+'" y="'+(H-10)+'" text-anchor="middle">'+escapeText(foot)+'</text>';
   return chartCard('每日工时堆叠时序','图注：深度工作能不能被保护，打断有没有固定规律',{w:W,h:H,body},true);
  })();

  // 三张图覆盖三个独立维度：类型结构（饼 + 气泡）、工单粒度（直方图）、时间分布（时序）
  return pieCard+histogramCard+quadrantCard+timelineCard;
 };
 // 当月所有工时条目：与表格、工时表同一份（JIRA 服务器工时）
 const entriesOf=month=>analysisEntries(month);
 // 当月按工时类型聚合后的明细（表格与气泡图共用）
 const groupStats=()=>{
  const month=analysisMonth?.value||todayText.slice(0,7);
  const groups=new Map();
  for(const entry of entriesOf(month)){
   const group=groups.get(entry.type)||{type:entry.type,hours:0,count:0,items:new Set()};
   group.hours+=entry.hours;group.count+=1;group.items.add(entry.itemKey);
   groups.set(entry.type,group);
  }
  return [...groups.values()].map(group=>Object.assign({},group,{
   items:group.items.size,
   perItem:group.items.size?group.count/group.items.size:group.count,
   perEntry:group.count?group.hours/group.count:0
  }));
 };
 if(analysisMonth)analysisMonth.onchange=()=>{monthSyncState.delete(analysisMonth.value);renderAnalysis();};
 // 主进程/工时表同步完成后，分析页跟着重画
 repaintAnalysis=renderAnalysis;
 renderAnalysis();
 /* 视图页签：工时记录 / 投入分析（状态写在 data-history-mode，避免和按钮的 data-history-view 撞名） */
 const mainNode=document.querySelector('.main');
 const viewButtons=[...document.querySelectorAll('.view-tabs [data-history-view]')];
 const setView=view=>{
  if(mainNode)mainNode.dataset.historyMode=view;
  viewButtons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.historyView===view)));
  if(view==='analysis'){
   renderAnalysis();
   if(mainNode)mainNode.scrollTop=0;
  }
 };
 viewButtons.forEach(button=>button.onclick=()=>setView(button.dataset.historyView));
 setView('records');
 render();
}
// 桌面贴边悬浮与置顶：状态由主进程推送，这里只切按钮外观和收起时的外壳。
function paintWindowState(state) {
 if(!state)return;
 document.body.dataset.dockMode=state.mode;
 if(state.edge)document.body.dataset.dockEdge=state.edge;
 const pin=$('#windowPin'),dock=$('#windowDock'),hint=$('#windowHint');
 if(pin){
  pin.setAttribute('aria-pressed',String(Boolean(state.pin)));
  pin.title=state.pin?'取消置顶':'窗口始终置顶';
 }
 if(dock){
  dock.setAttribute('aria-pressed',String(Boolean(state.docked)));
  const label=dock.querySelector('span');
  if(label)label.textContent=state.docked?'取消贴边':'贴边';
 }
 if(hint)hint.textContent=state.mode==='collapsed'?'鼠标移入即可滑出':state.mode==='snapped'?(state.pin?'已贴边 · 置顶常驻，不会自动收起':'已贴边 · 切走或鼠标离开后收起'):'拖到屏幕边缘自动收起，鼠标移入滑出';
}
async function wireWindowTools() {
 const pin=$('#windowPin'),dock=$('#windowDock');
 if(pin)pin.addEventListener('click',async()=>{
  try{paintWindowState(await call('toggleWindowPin'));}catch(error){toast(error.message);}
 });
 if(dock)dock.addEventListener('click',async()=>{
  try{
   const state=await call('windowState');
   paintWindowState(state?.docked?await call('undockWindow'):await call('dockWindow'));
  }catch(error){toast(error.message);}
 });
 // 收起后的把手：鼠标移入由主进程检测并滑出，这里兜一个点击。
 const strip=$('#dockStrip');
 if(strip)strip.addEventListener('click',async()=>{
  try{paintWindowState(await call('expandWindow'));}catch{}
 });
 window.workbench.onWindow?.(paintWindowState);
 try{paintWindowState(await call('windowState'));}catch{}
}

async function weekly(){
 const {mountWeekly}=await import('./weekly/week.js');
 await mountWeekly({host:main,call,refresh,getSnapshot:()=>snapshot,toast,calendar,onConfigure:()=>{focusAgentOnSettings=true;return navigate('settings');}});
}
async function settings(){
 const {mountSettings}=await import('./settings-view.js');
 await mountSettings({host:main,call,refresh,getSnapshot:()=>snapshot,toast,editJira:repairJiraConnection,focusAgent:focusAgentOnSettings,onResume:activeBatch?async()=>{const batch=await call('getBatch',{id:activeBatch});await navigate(batchSource(batch).startsWith('batch/')?'batch':'daily');await showBatch(batch,{open:true});}:null});
 repairJiraConnection=false;
 focusAgentOnSettings=false;
}
// The editor owns Escape even after a calendar rerender moves focus to body; its cancel handler must see the open picker first.
window.addEventListener('keydown',event=>{if(event.key==='Escape'&&!document.querySelector('.record-editor[open]')){document.querySelector('.date-popover')?.remove();document.querySelector('.hours-popover')?.remove();}});
wireWindowTools().catch(()=>{});
planner.preload().catch(()=>{});
navigate('daily').catch(error=>{main.innerHTML='<header class="topbar"><h1>PM工作台</h1></header><p>'+escapeText(error.message)+'</p><button id="retryLoad">重新打开</button>';$('#retryLoad').onclick=()=>location.reload();});
