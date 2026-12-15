import {randomUUID} from 'node:crypto';
import {types,defaultFields,invalid,nameOf,empty,normalize,checkDates} from './project-fields.js';

export const projectCommands=['projectLoad','projectCreate','projectRename','projectReorder','projectDelete','projectFieldSave','projectFieldDelete','projectFieldReorder','requirementSave','requirementDelete','requirementOpenLink','requirementAddTodo'];
function find(rows,id){
 return rows.find(x=>x.id===id)||invalid('找不到对应记录，请重新打开','id');
}
function reorder(rows,ids){
 const all=new Map(rows.map(x=>[x.id,x]));
 if(!Array.isArray(ids)||ids.length!==rows.length||new Set(ids).size!==rows.length||ids.some(id=>!all.has(id)))invalid('顺序必须完整且不重复','ids');
 return ids.map(id=>all.get(id));
}
function summaries(projects){
 return projects.map(({id,name,rows})=>({id,name,count:rows.length}));
}

// 只在现有字段上保留选项标识，防止同名重建时复用已删除的值。
function saveField(p,input){
 const old=input.id?find(p.fields,input.id):null;
 const id=old?.id||randomUUID(),type=input.type,label=nameOf(input.label,'label');
 if(!Number.isInteger(type)||!types[type])invalid('请选择字段类型','type');
 if(p.fields.some(f=>f.id!==id&&f.label===label))invalid('字段名称重复','label');
 if(old&&type!==old.type&&(old.builtin||p.rows.some(r=>!empty(r[id]))))invalid('已有数据或内置字段不能更换类型','type');
 const options=[];
 if(type===3||type===4){
  if(!Array.isArray(input.options)||!input.options.length)invalid('请添加至少一个选项','options');
  for(const item of input.options){
   const name=nameOf(item.name,'options'),color=item.color;
   const key=item.id?find(old?.options||[],item.id).id:randomUUID();
   if(options.some(o=>o.id===key||o.name===name)||!/^#[a-f0-9]{6}$/i.test(color))invalid('请核对选项名称和颜色','options');
   options.push({id:key,name,color});
  }
 }
 const field={id,type,label,options,builtin:!!old?.builtin,hidden:!!old?.hidden};
 if(old){
  for(const r of p.rows){
   if(empty(r[id]))delete r[id];
   else if([3,4].includes(type)&&[r[id]].flat().some(v=>!options.some(o=>o.id===v)))invalid('请先调整使用该选项的需求','options');
  }
  Object.assign(old,field,{custom:true});
 }else p.fields.push(field);
}
function editProject(p,command,d){
 switch(command){
 case 'projectFieldSave':return saveField(p,d.field);
 case 'projectFieldReorder':
  p.fields=reorder(p.fields,d.ids);
  // 列表按可见位置固定首列，需求名称仅约束必显。
  for(const f of p.fields)f.hidden=f.id!=='title'&&d.hidden.includes(f.id);
  return;
 case 'projectFieldDelete':
  if(find(p.fields,d.id).builtin)invalid('保留内置字段','id');
  p.fields=p.fields.filter(f=>f.id!==d.id);
  for(const r of p.rows)delete r[d.id];
  return;
 case 'requirementDelete':
  find(p.rows,d.id);
  p.rows=p.rows.filter(r=>r.id!==d.id);
  return;
 case 'requirementSave':{
  const row=d.id?find(p.rows,d.id):{id:randomUUID()};
  for(const [key,value] of Object.entries(d.changes))row[key]=normalize(find(p.fields,key),value);
  row.title=nameOf(row.title,'title');
  checkDates(row);
  if(!d.id)p.rows.push(row);
  return;
 }
 default:invalid('不支持的操作');
 }
}
export async function loadProject(store,projectId){
 const {projects}=await store.loadProjects();
 return {projects:summaries(projects),project:projects.find(p=>p.id===projectId)||projects[0]||null};
}
export async function readRequirement(store,d){
 const p=find((await store.loadProjects()).projects,d.projectId);
 return {p,row:find(p.rows,d.id)};
}
export async function saveProject(store,command,d){
 let project;
 const state=await store.updateProjects(s=>{
  if(command==='projectCreate'){
   project={id:randomUUID(),name:nameOf(d.name,'name'),fields:defaultFields(randomUUID),rows:[]};
   s.projects.push(project);
  }else if(command==='projectReorder')s.projects=reorder(s.projects,d.ids);
  else{
   const p=find(s.projects,d.projectId);
   if(command==='projectRename')p.name=nameOf(d.name,'name');
   else if(command==='projectDelete')s.projects=s.projects.filter(row=>row!==p);
   else {editProject(p,command,d);project=p;}
  }
 });
 return {projects:summaries(state.projects),project};
}
export async function openLink(store,d,open){
 let {type,value}=d;
 if(d.id){
  const {p,row}=await readRequirement(store,d);
  type=find(p.fields,d.fieldId).type;
  value=row[d.fieldId];
 }
 if(![6,7].includes(type)||empty(value))invalid('链接无效','link');
 let url=normalize({type,id:'link'},value);
 if(type===7){
  const site=(await store.loadConfig()).jira?.url;
  if(!site)invalid('未配置 JIRA 站点，请前往「链接与配置」设置。','issue');
  const base=new URL(site);
  base.pathname=base.pathname.replace(/\/+$/,'')+'/browse/'+url;
  base.hash=base.search='';
  url=normalize({type:6,id:'link'},base.href);
 }
 await open(url);
}
