import {loadProject,readRequirement} from './projects.js';
import {display} from './project-fields.js';

// 关联只在双方记录都存在时成立。主进程只向需求视图提供可显示的待办摘要。
const summary=({id,title,status})=>({id,title,done:status==='已完成'});
const count=state=>state.todos.filter(t=>t.status!=='已完成').length;
export async function projectLoad(store,todos,d){
 const result=await loadProject(store,d.projectId);
 result.links={};
 try{
  const {state}=await todos.call('todoLoad');
  const ids=new Set(result.project?.rows.map(r=>r.id));
  for(const t of state.todos)if(ids.has(t.sourceRequirementId))result.links[t.sourceRequirementId]=summary(t);
  result.count=count(state);
 }catch(e){result.linkError=e.message;result.count=null;}
 return result;
}
export async function joinTodo(store,todos,d){
 const {p,row}=await readRequirement(store,d);
 const priority=display(p.fields.find(f=>f.id==='level'),row.level);
 const {state,id}=await todos.createFromRequirement(row.id,{
  title:row.title,description:'项目：'+p.name+(row.issue?'\n工单号：'+row.issue:''),
  priority:['高','中','低'].includes(priority)?priority:'',dueDate:row.end||''
 });
 return {todo:summary(state.todos.find(t=>t.id===id)),count:count(state)};
}
