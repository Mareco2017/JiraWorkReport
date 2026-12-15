import {types,normalize,checkDates} from '../../project-fields.js';
import {bindFieldDrag} from './field-order.js';
import {calendar,closeCalendar} from '../work-date.js';
import {icon,esc,typeIcon,chip,pick,bindOptions,opt} from './controls.js';

export function editors({host,$,current,db,render,toast,save,link}){
 function done(message='已保存'){
  closeAll();render();toast(message);
 }
function closeAll(){
 closeCalendar();host.querySelectorAll('dialog').forEach(d=>{d.close();d.remove();});
}
function layer(id,css){
 const el=document.createElement('dialog');el.className=css;el.dataset.scene=id;
 host.append(el);
 el.dismiss=()=>{
  closeCalendar();el.close();el.remove();
 };
 el.oncancel=e=>{e.preventDefault();el.dismiss();};
 return el;
}
function choose(key){
 const p=current(),menu=layer(key+'-menu','query-menu pool-menu'),sort=key==='sort';
 const fields=[{id:'',label:sort?'默认顺序':'不分组'},...p.fields];
 const paint=()=>{
  menu.innerHTML=fields.map(f=>`<button data-field="${f.id}" aria-checked="${p[key]===f.id}" class="${p[key]===f.id?'chosen':''}">${f.id?typeIcon(f.type):icon(sort?'sort':'list')}<span class="menu-name">${esc(f.label)}</span><span class="check-slot">${p[key]===f.id?icon('check'):''}</span></button>`).join('')+
  (sort?`<div class="direction"><button data-dir="0" class="${p.desc?'':'chosen'}">升序</button><button data-dir="1" class="${p.desc?'chosen':''}">降序</button></div>`:'');
 };
 paint();menu.showModal();
 const b=$('#tool-'+key).getBoundingClientRect();
 menu.style.top=b.bottom+5+'px';menu.style.left=Math.min(innerWidth-230,b.left)+'px';
 menu.onclick=e=>{
  const {field,dir}=e.target.closest('button')?.dataset||{};
  if(dir!==undefined){p.desc=dir==='1';paint();render();return;}
  if(field!==undefined){p[key]=field;render();menu.dismiss();}
  else if(e.target===menu)menu.dismiss();
 };
}
function dialog(id,title,body,submit,save,css='small-dialog',extra=''){
 const el=layer(id,'pool-dialog '+css);
 el.setAttribute('aria-label',title);
 el.innerHTML=`<form novalidate><div class="dialog-header"><div><h2>${esc(title)}</h2>${css==='editor-dialog'?'<p>'+esc(current().name)+'</p>':''}</div><button type="button" class="icon-button" data-dismiss aria-label="关闭">${icon('close')}</button></div>
 <div class="${css==='group-manager-dialog'?'manager-body':'editor-body'}">${body}</div><div hidden class="inline-alert" role="alert"></div>
 <div class="dialog-footer">${extra}<button type="button" data-dismiss>取消</button><button class="${css==='confirm-dialog'?'danger-button':'primary'}" type="submit">${submit}</button></div></form>`;
 el.querySelectorAll('[data-dismiss]').forEach(b=>b.onclick=el.dismiss);
 const form=el.querySelector('form');
 el.error=text=>{const msg=el.querySelector('.inline-alert');msg.textContent=text;msg.hidden=!text;};
 form.onsubmit=async e=>{
  e.preventDefault();
  const button=form.querySelector('[type=submit]');
  if(button.disabled)return;
  button.disabled=true;
  el.querySelector('.inline-alert').hidden=true;
  try{await save(new FormData(form),el);}
  catch(error){el.error(error.message);}
  finally{button.disabled=false;}
 };
 el.showModal();return el;
}
function removeOption(id,title,warning,fn,afterDelete){
 return dialog(id,title,'<p>'+esc(warning)+'</p>','确认删除',async(_,el)=>{await fn();if(afterDelete)afterDelete(el);else done('已删除');},'confirm-dialog');
}
function input(label,name,value=''){
 return `<div class="field"><label for="${name}">${label}<span class="required">*</span></label><input id="${name}" name="${name}" value="${esc(value)}" autocomplete="off"></div>`;
}
function projectForm(p){
 return dialog(p?'project-rename':'project-create',p?'修改项目名称':'新建项目',input('项目名称','projectName',p?.name),'保存',async(data,el)=>{
  const name=data.get('projectName').trim();
  if(!name)return el.error('请填写项目名称');
  await save(p?'projectRename':'projectCreate',{name,projectId:p?.id});
  $('#findProject').value='';done();
 });
}
function deleteProject(p){
 removeOption('project-delete','删除项目「'+p.name+'」？',`将永久删除本项目的 ${p.count} 条需求及全部字段配置，删除后无法恢复。仅解除待办关联，个人待办、子任务、评论和工时记录都会保留。`,()=>{
  return save('projectDelete',{projectId:p.id});
 });
}
// 仅在保存顺序时提交排序和显隐草稿，取消不改变原始数组。
function manage(fields){
 const p=current(),source=()=>fields?p.fields:db.list;
 let ids=source().map(v=>v.id);
 const hidden=new Set(source().filter(f=>f.hidden).map(f=>f.id));
 const add=fields?`<button type="button" class="managed-link" id="addField">${icon('plus')}新增字段</button>`:'';
 const dlg=dialog(fields?'field-manage':'project-manage',fields?'字段管理':'管理项目','',fields?'保存顺序与显示':'保存顺序',async()=>{
  await save(fields?'projectFieldReorder':'projectReorder',{ids,hidden:[...hidden]});
  done();
 },'group-manager-dialog',add);
 const body=dlg.querySelector('.manager-body');
 // 子弹窗已经单独写入。按 ID 合并最新字段，不把父窗尚未提交的顺序写入列表。
 function fieldSaved(child){
  child.dismiss();
  const latest=p.fields.map(f=>f.id),remaining=new Set(latest),previous=new Set(ids);
  ids=ids.filter(id=>remaining.has(id)).concat(latest.filter(id=>!previous.has(id)));
  for(const id of hidden)if(!remaining.has(id))hidden.delete(id);
  render();paint();
  if(ids.length>previous.size)body.scrollTop=body.scrollHeight;
 }
 function move(from,to){
  ids.splice(to,0,...ids.splice(from,1));
  paint();
  body.querySelector('[data-i="'+to+'"]').scrollIntoView({block:'nearest'});
 }
 function paint(){
  const byId=new Map(source().map(v=>[v.id,v]));
  const head=fields?'<div class="field-grid field-head"><span></span><span>列表显示</span><span>字段名称</span><span>字段类型</span><span>操作</span><span>调整顺序</span></div>':'';
  body.innerHTML=head+ids.map((id,i)=>{
   const v=byId.get(id);
   const label=esc(fields?v.label:v.name);
   const canEdit=!fields||!v.builtin||v.type===3;
   const toggle=fields?`<input type="checkbox" class="todo-checkbox" aria-label="展示${label}" ${hidden.has(id)?'':'checked'} ${v.id==='title'?'disabled title="需求名称始终展示"':''}>`:'';
   const edit=canEdit?`<button type="button" class="managed-link" data-cmd="edit">${fields?(v.builtin?'配置选项':'编辑'):'改名'}</button>`:'';
   const del=!fields||!v.builtin?'<button type="button" class="managed-link danger" data-cmd="remove">删除</button>':'';
   const grip=!fields?'':`<span class="field-grip" title="拖动调整${label}的位置" aria-hidden="true"><svg viewBox="0 0 16 18"><path d="M5 4h.1M11 4h.1M5 9h.1M11 9h.1M5 14h.1M11 14h.1"/></svg></span>`;
   return `<div class="managed-group-row ${fields?'field-grid':''}" data-i="${i}">${grip}${toggle}
    <span class="managed-group-name" title="${label}">${label}</span>
    ${fields?'<span class="group-type">'+typeIcon(v.type)+types[v.type]+'</span>':''}
    <div class="field-actions">${edit}${del}</div><div class="order-actions">
    <button type="button" class="icon-button" title="上移" aria-label="上移${label}" data-cmd="up" ${i>0?'':'disabled'}>${icon('chevron')}</button>
    <button type="button" class="icon-button" title="下移" aria-label="下移${label}" data-cmd="down" ${i===ids.length-1?'disabled':''}>${icon('chevron')}</button></div></div>`;
  }).join('')||'<div class="manager-empty">暂无项目</div>';
 }
 body.onclick=e=>{
  const row=e.target.closest('[data-i]');if(!row)return;
  const i=+row.dataset.i,id=ids[i],v=source().find(item=>item.id===id),cmd=e.target.closest('button')?.dataset.cmd;
  if(e.target.type==='checkbox'){if(e.target.checked)hidden.delete(id);else hidden.add(id);}
  if(cmd==='edit')fields?fieldForm(v,fieldSaved):projectForm(v);
  if(cmd==='remove')fields?deleteField(v,fieldSaved):deleteProject(v);
  if(cmd==='up'||cmd==='down')move(i,i+(cmd==='up'?-1:1));
 };
 if(fields){
  bindFieldDrag(body,move);
  $('#addField').onclick=()=>fieldForm(null,fieldSaved);
 }
 paint();return dlg;
}
function deleteField(f,afterDelete){
 removeOption('field-delete','删除字段「'+f.label+'」？','将永久清除本项目全部需求中这一列的数据，删除后无法恢复。',()=>{
  return save('projectFieldDelete',{id:f.id});
 },afterDelete);
}
function selectOptions(items,value){
 return items.map((name,i)=>`<option value="${i}" ${value===i?'selected':''}>${name}</option>`).join('');
}
function fieldForm(f,afterSave){
 const p=current(),locked=f&&p.rows.some(r=>String(r[f.id]??'').length>0);
 const content=(f?.builtin?'':input('字段名称','fieldName',f?.label)+`<div class="field"><label for="fieldType">字段类型</label><select id="fieldType" ${locked?'disabled':''}>${selectOptions(types,f?.type||0)}</select>${locked?'<div class="group-type">此字段已有数据，类型已锁定。</div>':''}</div>`)+
 `<div id="options" class="field"><div class="opt-head"><span>选项名称</span><span>标签颜色</span></div><div id="optionList">${(f?.options||[]).map(opt).join('')}</div><button type="button" class="quiet-link" id="moreOptions">${icon('plus')}添加选项</button></div>`;
 const dlg=dialog(f?.builtin?'field-options':f?'field-edit':'field-create',f?.builtin?'配置'+f.label+'选项':f?'编辑字段':'新增字段',content,'保存',async(data,el)=>{
  const label=f?.builtin?f.label:data.get('fieldName').trim(),type=f?.builtin?3:+$('#fieldType').value;
  if(!label||p.fields.some(v=>v!==f&&v.label===label))return el.error('请填写不重复的字段名称');
  const options=[];
  if([3,4].includes(type)){
   for(const row of el.querySelectorAll('.opt')){
    const [color,name]=row.querySelectorAll('input'),next=name.value.trim();
    if(!next||options.some(o=>o.name===next))return el.error('请填写不重复的选项名称');
    const id=row.dataset.old===''?undefined:f.options[row.dataset.old].id;
    options.push({id,name:next,color:color.value});
   }
   if(!options.length)return el.error('请添加至少一个选项');
  }
  await save('projectFieldSave',{field:{id:f?.id,label,type,options}});
  afterSave(el);
 });
 bindOptions();
 if(!f?.builtin)pick($('#fieldType'));
 function change(){
  $('#options').hidden=!f?.builtin&&![3,4].includes(+$('#fieldType').value);
  if(!$('#options').hidden&&!$('.opt'))$('#moreOptions').click();
 }
 if(!f?.builtin)$('#fieldType').onchange=change;
 change();return dlg;
}


function deleteRequirement(r){
 removeOption('requirement-delete','删除需求「'+r.title+'」？','所有分组都会移除此需求，删除后无法恢复。关联的个人待办、子任务、评论和工时记录均保留。',()=>{
  return save('requirementDelete',{id:r.id});
 });
}
function requirement(r){
 const p=current();
 function control(f){
  const {type,id,label}=f,value=r?.[id]??'',v=esc(value);
  let html=`<input id="i-${id}" name="${id}" value="${v}" ${type===2?'type="number" step="any"':''} autocomplete="off">`;
  if(type===1)html=`<textarea id="i-${id}" name="${id}">${v}</textarea>`;
  if(type===3)html=`<select id="i-${id}" name="${id}"><option value="">请选择</option>${f.options.map(o=>`<option value="${o.id}" ${o.id===value?'selected':''}>${esc(o.name)}</option>`).join('')}</select>`;
  if(type===4)html=f.options.map(o=>`<label class="choice"><input type="checkbox" class="todo-checkbox" name="${id}" value="${o.id}" ${value.includes(o.id)?'checked':''}>${chip(o.name,o.color)}</label>`).join('');
  if(type===5)html=`<input type="hidden" name="${id}" value="${v}"><button type="button" id="i-${id}" class="date-field-button" data-datekey="${id}">${icon('calendar')}<span>${v||'选择日期'}</span></button><button type="button" class="quiet-link" ${v?'':'hidden'}>清空</button>`;
  if([6,7].includes(type)&&v)html+=`<button type="button" class="quiet-link" data-open="${id}" data-type="${type}">打开${type===7?'工单':'链接'} ↗</button>`;
  return `<div class="field"><label for="i-${id}">${esc(label)}${id==='title'?'<span class="required">*</span>':''}</label>${html}<div id="err-${id}" class="field-error" role="alert"></div></div>`;
 }
 const fields=['title','issue','level','status','start','end'].map(id=>p.fields.find(f=>f.id===id));
 const pair=(a,b)=>`<div class="field-row">${control(fields[a])}${control(fields[b])}</div>`;
 const content=control(fields[0])+control(fields[1])+pair(2,3)+pair(4,5)+p.fields.filter(f=>!f.builtin).map(control).join('');
 const dlg=dialog(r?'requirement-detail':'requirement-create',r?'需求详情':'新建需求',content,'保存',async(data,el)=>{
  const next={},errors={};
  for(const f of p.fields){
   try{
    next[f.id]=normalize(f,f.type===4?data.getAll(f.id):data.get(f.id));
   }catch(error){errors[f.id]=error.message;}
  }
  try{checkDates(next);}catch(error){errors.end=error.message;}
  for(const f of p.fields){
   $('#err-'+f.id).textContent=errors[f.id]||'';
   $('#i-'+f.id)?.setAttribute('aria-invalid',String(Boolean(errors[f.id])));
  }
  if(Object.keys(errors).length){el.querySelector('[aria-invalid=true]')?.focus();return;}
  const changes=Object.fromEntries(Object.entries(next).filter(([k,v])=>!r||JSON.stringify(v)!==JSON.stringify(r[k]??'')));
  await save('requirementSave',{id:r?.id,changes});
  if(!r)current().query='';
  done(r?'已保存':'已新建需求');
 },'editor-dialog',r?'<button type="button" id="deleteRow" class="managed-link danger">删除需求</button>':'');
 for(const f of p.fields)if(f.type===3)pick($('#i-'+f.id),f);
 if(r)$('#deleteRow').onclick=()=>deleteRequirement(r);
 dlg.querySelectorAll('[data-datekey]').forEach(b=>{
  const field=b.previousElementSibling,clear=b.nextElementSibling;
  function set(value){field.value=value;b.querySelector('span').textContent=value||'选择日期';clear.hidden=!value;}
  b.onclick=()=>calendar(b,field.value,set);clear.onclick=()=>set('');
 });
 dlg.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>{
  link({value:$('#i-'+b.dataset.open).value,type:+b.dataset.type},dlg);
 });
 return dlg;
}


 return {projectForm,manage,requirement,choose,closeAll};
}
