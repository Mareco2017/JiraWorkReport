import {template} from './template.js';
import {icon,esc,chipStyle} from './controls.js';
import {query} from './query.js';
import {editors} from './editors.js';
import {drawList} from './list.js';
import {timeline} from './gantt.js';

// 只有用户调整的目标列宽跨重启保留，筛选、分组及窗口缩窄产生的临时宽度不落盘。
const widthKey=id=>'pm-project-widths:'+id;
const preferences=new Map();
let selected;
export function mountProject(host,{call,onCount,showTodo}){
 host.classList.add('todo-product','project-view');
 host.innerHTML=template;
 const $=s=>host.querySelector(s),pool=$('#pool');
 const controller=new AbortController(),{signal}=controller;
 let project,links={},linkError,scene='',timer,detachList;
 const db={list:[]};
 const current=()=>project;
 const task=r=>links[r.id];
 const components={pool,current,linked,action,band,saveWidths};
 const gantt=timeline({...components,task,save,render,toast,notice,signal,$});
 const {projectForm,manage,requirement,choose,closeAll}=editors({host,$,current,db,render,toast,save,link});
 function saveWidths(p){
  localStorage.setItem(widthKey(p.id),JSON.stringify(p.widths));
 }
 function select(data){
  selected=data?.id;
  if(!data){project=null;return;}
  if(!preferences.has(selected)){
   const widths=JSON.parse(localStorage.getItem(widthKey(selected)))??{};
   preferences.set(selected,{query:'',sort:'',group:'',desc:false,chart:false,folded:{},widths});
  }
  project=Object.assign({},data,preferences.get(selected));
 }
 function remember(){
  if(!project)return;
  const {query,sort,group,desc,chart,folded,widths}=project;
  preferences.set(project.id,{query,sort,group,desc,chart,folded,widths});
 }
 async function load(id){
  scene='loading';render();
  try{
   const data=await call('projectLoad',{projectId:id});
   if(signal.aborted)return;
   db.list=data.projects;
   select(data.project);
   links=data.links;linkError=data.linkError;
   onCount(data.count);scene='';
  }catch{scene='load-error';}
  if(!signal.aborted){render();if(project?.chart)gantt.positionDays();}
 }
 async function save(command,d){
  const result=await call(command,{projectId:selected,...d});
  if(signal.aborted)return;
  db.list=result.projects;
  if(command==='projectCreate'){
   select(result.project);links={};
  }else if(command==='projectDelete'){
   preferences.delete(d.projectId);
   localStorage.removeItem(widthKey(d.projectId));
   if(d.projectId===selected){
    $('#findProject').value='';
    if(db.list.length)return load(db.list[0].id);
    select(null);
   }
  }else if(result.project?.id===selected){
   Object.assign(project,result.project);
   if(command==='projectFieldReorder'&&!project.chart)pool.scrollLeft=0;
   if(command==='requirementDelete')delete links[d.id];
   if(command==='projectFieldDelete'){
    for(const key of ['sort','group'])if(project[key]===d.id)project[key]='';
    delete project.widths[d.id];delete project.folded[d.id];
    saveWidths(project);
   }
  }else if(project)project.name=db.list.find(p=>p.id===selected).name;
 }
 async function join(r){
  if(task(r))return showTodo(task(r).id);
  const projectId=selected;
  try{
   const result=await call('requirementAddTodo',{projectId,id:r.id});
   if(signal.aborted||selected!==projectId)return;
   links[r.id]=result.todo;onCount(result.count);render();toast('已加入个人待办');
  }catch(error){if(!signal.aborted)notice(error.message,'重试',()=>join(r));}
 }
 async function link(payload,dlg){
  try{await call('requirementOpenLink',{projectId:selected,...payload});}
  catch(e){if(!signal.aborted)dlg?dlg.error(e.message):notice(e.message);}
 }
$('#tool-search').insertAdjacentHTML('afterend',`<div class="search-control" id="searchBox" hidden>${icon('search')}<input id="keyword" aria-label="搜索需求" placeholder="搜索需求"><button class="icon-button" id="clear" aria-label="清空搜索">${icon('close')}</button></div>`);
function toast(message,stay=false){
 clearTimeout(timer);$('#feedback')?.remove();
 const el=document.createElement('div');el.className='toast';el.id='feedback';el.role='status';el.textContent=message;
 host.append(el);
 if(!stay)timer=setTimeout(()=>el.remove(),1900);
}
function notice(text,label,fn){
 $('#notice')?.remove();
 pool.insertAdjacentHTML('beforebegin',`<div id="notice" class="inline-alert" role="alert">${esc(text)}<button class="quiet-link">${label||'知道了'}</button></div>`);
 $('#notice button').onclick=()=>{$('#notice').remove();if(fn)fn();};
}
function projectNav(){
 const word=$('#findProject').value.trim().toLowerCase();
 $('#groupNav').innerHTML=db.list.map((p,i)=>p.name.toLowerCase().includes(word)?
 `<div class="group-item ${p.id===selected?'active':''}"><button class="group-button" data-index="${i}" aria-current="${p.id===selected}"><span class="group-name" title="${esc(p.name)}">${esc(p.name)}</span><span class="group-number">${p.count}</span></button></div>`:'').join('')||
 (word?'<div class="manager-empty">未找到项目<br><button class="quiet-link" id="clearProjects">清空搜索</button></div>':'');
}
function blank(title,label,fn){
 pool.innerHTML=`<div class="state-content">${scene==='loading'?'<div class="spinner"></div>':'<div class="state-icon">'+icon('list')+'</div>'}<h3>${title}</h3>${label?'<div class="state-actions"><button class="primary">'+label+'</button></div>':''}</div>`;
 if(label)pool.querySelector('button').onclick=fn;
}
function searchBox(open){
 $('#tool-search').hidden=open;$('#searchBox').hidden=!open;
 $('#keyword').value=current()?.query||'';
}
function render(){
 detachList?.();detachList=null;
 remember();projectNav();$('#notice')?.remove();
 const p=current(),busy=['loading','load-error'].includes(scene);

 $('#currentGroupTitle').textContent=p?.name||'项目管理';
 $('#groupTotal').textContent='';
 $('.toolbar').hidden=!p||busy;$('#newRequirement').hidden=!p||busy;
 $('#manageGroups').disabled=!p||busy;$('#addGroup').disabled=busy;$('#findProject').disabled=busy;
 if(busy){
  $('#groupNav').innerHTML='';
  return scene==='loading'?blank('正在读取项目…'):blank('项目读取失败','重试',()=>load(selected));
 }
 if(!p)return blank('还没有项目','新建项目',()=>projectForm());
 searchBox(Boolean(p.query)||document.activeElement===$('#keyword'));
 for(const k of ['sort','group']){
  const f=p.fields.find(f=>f.id===p[k]),btn=$('#tool-'+k);
  if(k==='group')btn.innerHTML=icon('group')+'<span>'+(f?'按'+esc(f.label)+'分组':'分组方式')+'</span>';
  btn.classList.toggle('chosen',!!f);btn.title=f?f.label+(k==='sort'?(p.desc?' · 降序':' · 升序'):''):'';
 }
 if(linkError)notice(linkError,'重试',()=>load(selected));
 const {total,groups}=query(p,p);
 for(const btn of host.querySelectorAll('[data-view]')){
  const active=(btn.dataset.view==='chart')===p.chart;
  btn.classList.toggle('active',active);
  btn.setAttribute('aria-selected',String(active));
 }

 $('#groupTotal').textContent=total+' 条需求';
 if(!p.rows.length)return blank('项目中还没有需求','新建需求',()=>requirement());
 if(!total)return blank('没有匹配的需求','清空搜索',clearQuery);
 if(p.chart)gantt.draw(groups);else detachList=drawList(groups,components);
 // 切换分组字段后重新量取最宽标签，让各组数量对齐。
 pool.style.removeProperty('--name-width');
 const names=Array.from(pool.querySelectorAll('.band-name'));
 if(names.length)pool.style.setProperty('--name-width',Math.max(...names.map(n=>Math.ceil(n.getBoundingClientRect().width)))+'px');
 pool.querySelectorAll('.band-toggle[aria-expanded=false]').forEach(button=>setGroupOpen(button,false));
}
function linked(r){
 const t=task(r);
 if(!t)return '<span class="unset" aria-label="未加入待办">—</span>';
 const complete=t.done;
 const clock='<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
 return `<span class="task-note ${complete?'done':''}" title="${esc(t.title)}">${complete?icon('check')+'已完成':clock+'未完成'}</span>${t.title===r.title?'':'<small class="clip" title="'+esc(t.title)+'">'+esc(t.title)+'</small>'}`;
}
function action(r){
 if(linkError)return '—';
 return `<div class="pool-action"><button class="quiet-link" data-task="${r.id}">${task(r)?'查看待办':'加入待办'}</button></div>`;
}
pool.addEventListener('click',e=>{
 const target=e.target.closest('button[data-id],button[data-task],button[data-link]');
 if(!target)return;
 const d=target.dataset,r=current().rows.find(row=>row.id===(d.id||d.task));
 if(d.task)join(r);else if(d.id)requirement(r);else link({id:d.link,fieldId:d.field});
});
function clearQuery(){
 current().query='';$('#keyword').blur();render();
}
$('#clear').onclick=clearQuery;
$('#tool-search').onclick=()=>{searchBox(true);$('#keyword').focus();};
$('#keyword').oninput=e=>{current().query=e.target.value;render();};
$('#keyword').onkeydown=e=>{if(e.key==='Escape')clearQuery();};
$('#findProject').oninput=e=>{projectNav();};
$('#groupNav').onclick=e=>{
 if(e.target.id==='clearProjects'){$('#findProject').value='';projectNav();return;}
 const b=e.target.closest('[data-index]');
 if(b)load(db.list[+b.dataset.index].id);
};
function collapse(v){
 $('#shell').classList.toggle('groups-collapsed',v);$('#groupSidebar').hidden=v;$('#expandGroups').hidden=!v;
}
$('#collapseGroups').onclick=()=>collapse(true);
$('#expandGroups').onclick=()=>collapse(false);
$('#newRequirement').onclick=()=>requirement();
$('#addGroup').onclick=()=>projectForm();
$('#manageGroups').onclick=()=>manage(false);
$('#tool-fields').onclick=()=>manage(true);
$('#tool-group').onclick=()=>choose('group');
$('#tool-sort').onclick=()=>choose('sort');
function band(key,count){
 const p=current(),f=p.fields.find(f=>f.id===p.group);
 const option=f.options.find(o=>o.id===key);
 const label=option?.name??(key===''?'未填写':String(key));
 const tint=option?.color||'#617086';
 const name=esc(label),expanded=!p.folded?.[f.id]?.includes(key);
 return `<button type="button" class="band-toggle" aria-expanded="${expanded}" data-label="${esc(JSON.stringify(key))}">
  <span class="band-title">${icon('chevron')}<span class="band-slot"><span class="band-name" style="${chipStyle(tint)}" title="${name}">${name}</span></span><span class="band-count">${count} 条</span></span>
 </button>`;
}
// 列表行与甘特时间行都在两个组标题之间。隐藏当前组的行，不改变共享需求和日期轴。
function setGroupOpen(button,open){
 button.setAttribute('aria-expanded',String(open));
 let row=button.closest('.band').nextElementSibling;
 while(row&&!row.classList.contains('band')){
  row.hidden=!open;row=row.nextElementSibling;
 }
}
pool.addEventListener('click',e=>{
 const button=e.target.closest('.band-toggle');
 if(!button)return;
 const p=current(),key=JSON.parse(button.dataset.label);
 p.folded??={};
 const folded=new Set(p.folded[p.group]);
 const open=folded.has(key);
 if(open)folded.delete(key);else folded.add(key);
 p.folded[p.group]=[...folded];
 setGroupOpen(button,open);remember();
});


 for(const btn of host.querySelectorAll('[data-view]'))btn.onclick=()=>{
  project.chart=btn.dataset.view==='chart';
  pool.scrollTo(0,0);render();
 };
 load(selected);
 return ()=>{
  detachList?.();controller.abort();clearTimeout(timer);closeAll();host.replaceChildren();
  host.classList.remove('todo-product','project-view');
 };
}
