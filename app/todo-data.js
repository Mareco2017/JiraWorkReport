// 磁盘和 IPC 入口在这里校验待办数据；内部同步使用已校验的工时。
import {HOURS_ERROR,hoursValid} from './worklogs.js';
export const todoStatuses = ['待处理','进行中','已完成'];
export const todoPriorities = ['','高','中','低'];
export const workLogStates = ['recorded','submitted'];
export const WORKLOG_MAX = 50;

/** 旧记录没有单笔描述，仍使用待办标题带入。 */
export function todoWorkLogOrigin(entry,todoTitle) {
 return {day:entry.day,hours:entry.hours,title:entry.description||todoTitle};
}

/** 用带入时的值区分草稿手改和待办更新；旧草稿的原始标题保存在 sourceText。 */
export function refreshTodoDraft(draft,entry) {
 const origin={},conflicts={};
 for(const field of ['day','hours','title']){
  const old=draft.todoOrigin?.[field]??(field==='title'?draft.sourceText??draft.title:undefined),current=entry[field];
  const manual=field==='hours'&&draft[field]!==''?Number(draft[field]):draft[field];
  if(old===current || manual===current){origin[field]=current;continue;}
  if(old===manual){draft[field]=current;origin[field]=current;continue;}
  origin[field]=old;
  conflicts[field]={previous:old,current};
 }
 draft.todoOrigin=origin;
 draft.todoConflicts=conflicts;
}
export function todoValidation(message,field) {return Object.assign(new Error(message),{code:'TODO_VALIDATION',field});}
export function todoObject(value,field) {
 if(!value||typeof value!=='object'||Array.isArray(value))throw todoValidation('请提供有效的待办信息',field);
 return value;
}
export function todoText(value,field,{required=false,trim=false}={}) {
 if(typeof value!=='string')throw todoValidation('请填写有效文字',field);
 const result=trim?value.trim():value;
 if(required&&!result.trim())throw todoValidation('此项不能为空',field);
 return result;
}
export function todoDate(value,field='dueDate') {
 todoText(value,field);
 if(value && (!/^\d{4}-\d{2}-\d{2}$/.test(value)||Number.isNaN(Date.parse(value+'T12:00:00Z'))||new Date(value+'T12:00:00Z').toISOString().slice(0,10)!==value))throw todoValidation('请选择有效截止日期',field);
 return value;
}
export function todoChoice(value,choices,field) {
 if(!choices.includes(value))throw todoValidation('请选择有效选项',field);
 return value;
}
/** 描述可不填，以兼容旧记录及新建时快捷记工时；登记状态仍由主进程回写。 */
export function todoWorkLogEntry(value) {
 const source=todoObject(value,'workLog');
 const hours=Number(source.hours);
 // 与提交时的工时规则保持一致：至少 HOURS_MIN，且是步长的整数倍。
 if(source.hours===''||source.hours===null||source.hours===undefined||!hoursValid(hours))throw todoValidation(HOURS_ERROR,'hours');
 const day=todoDate(source.day ?? '','day');
 if(!day)throw todoValidation('请选择有效的工作日期','day');
 // 已确认允许未来日期，这里不比较 today。
 const description=Object.hasOwn(source,'description')?todoText(source.description,'description',{trim:true}):'';
 return description?{day,hours,description}:{day,hours};
}
/** 修改时缺少描述表示不改，传空字符串则清除描述。 */
export function todoWorkLogPatch(value) {
 const source=todoObject(value,'workLog'),patch={};
 if(Object.hasOwn(source,'hours')){
  const hours=Number(source.hours);
  if(source.hours===''||source.hours===null||source.hours===undefined||!hoursValid(hours))throw todoValidation(HOURS_ERROR,'hours');
  patch.hours=hours;
 }
 if(Object.hasOwn(source,'day')){
  const day=todoDate(source.day ?? '','day');
  if(!day)throw todoValidation('请选择有效的工作日期','day');
  patch.day=day;
 }
 if(Object.hasOwn(source,'description'))patch.description=todoText(source.description,'description',{trim:true});
 if(!Object.keys(patch).length)throw todoValidation('请填写要修改的工时','workLog');
 return patch;
}

/** 子任务标题与现有待办标题共用必填、去首尾空白规则。 */
export function todoSubtaskTitle(value) {
 return todoText(value,'title',{required:true,trim:true});
}
/** 完成状态必须是布尔值，不能用字符串或空值代替。 */
export function todoSubtaskDone(value) {
 if(typeof value!=='boolean')throw todoValidation('请选择有效的子任务完成状态','done');
 return value;
}

export const sumWorkLogs = (todo,{pendingOnly=false}={}) => (todo?.workLogs || [])
 .filter(entry=>!pendingOnly||entry.state!=='submitted')
 .reduce((sum,entry)=>sum+Number(entry.hours||0),0);
export function todoFields(value,{create=false}={}) {
 const source=todoObject(value,'changes'),fields={};
 for(const field of ['title','description','dueDate','priority','groupId']){
  if(!Object.hasOwn(source,field)&&!create)continue;
  const v=source[field]??(Object.hasOwn(source,field)?null:'');
  if(field==='dueDate')fields[field]=todoDate(v);
  else if(field==='priority')fields[field]=todoChoice(v,todoPriorities,field);
  else fields[field]=todoText(v,field,{required:field==='title',trim:field==='title'});
 }
 return fields;
}

/** 严格读取当前格式，损坏的个人清单不能退化为空清单再被下一次保存覆盖。 */
export function validateTodoState(value) {
 const state=todoObject(value,'state');
 if(!Array.isArray(state.groups)||!Array.isArray(state.todos))throw todoValidation('本机待办格式不正确','state');
 const groups=new Set(),names=new Set(),items=new Set(),comments=new Set();
 if(state.groupOrderManual!==undefined&&typeof state.groupOrderManual!=='boolean')throw todoValidation('本机分组排序标记不正确','groupOrderManual');
 const unique=(set,id,field)=>{todoText(id,field,{required:true});if(set.has(id))throw todoValidation('本机记录编号重复',field);set.add(id);};
 const time=value=>{if(typeof value!=='string'||!Number.isFinite(Date.parse(value)))throw todoValidation('本机记录时间不正确','createdAt');};
 for(const group of state.groups){todoObject(group,'groups');unique(groups,group.id,'groupId');const name=todoText(group.name,'name',{required:true,trim:true});if(name==='全部'||names.has(name))throw todoValidation('本机分组名称重复','name');names.add(name);if(group.createdAt!==undefined)time(group.createdAt);}
 for(const todo of state.todos){
  todoObject(todo,'todos');unique(items,todo.id,'id');
  for(const field of ['title','description','dueDate','priority','groupId'])if(!Object.hasOwn(todo,field))throw todoValidation('本机待办缺少字段',field);
  if(todo.sourceRequirementId!==undefined)todoText(todo.sourceRequirementId,'sourceRequirementId',{required:true,trim:true});
  todoFields(todo,{create:true});todoChoice(todo.status,todoStatuses,'status');time(todo.createdAt);time(todo.updatedAt);
  if(todo.groupId&&!groups.has(todo.groupId))throw todoValidation('本机待办分组不存在','groupId');
  // 旧记录没有子任务字段时按空数组读取；存在但格式不正确仍按文件损坏处理。
  if(todo.subtasks===undefined)todo.subtasks=[];
  if(!Array.isArray(todo.subtasks))throw todoValidation('本机子任务格式不正确','subtasks');
  const subtaskIds=new Set();
  for(const subtask of todo.subtasks){
   todoObject(subtask,'subtasks');unique(subtaskIds,subtask.id,'subtaskId');
   todoSubtaskTitle(subtask.title);todoSubtaskDone(subtask.done);
  }
  // 完成时间与工时账本是在旧数据之后新增的字段，缺省视为未填写，不能因此判定文件损坏。
  if(todo.completedAt!==undefined)time(todo.completedAt);
  if(todo.workLogs!==undefined&&todo.workLogs!==null){
   if(!Array.isArray(todo.workLogs))throw todoValidation('本机工时记录格式不正确','workLogs');
   if(todo.workLogs.length>WORKLOG_MAX)throw todoValidation('单条待办的工时记录过多','workLogs');
   for(const entry of todo.workLogs){
    todoObject(entry,'workLogs');
    todoText(entry.id,'entryId',{required:true});
    todoWorkLogEntry(entry);todoChoice(entry.state,workLogStates,'state');
    for(const field of ['worklogId','recordId','targetKey'])if(entry[field]!==undefined)todoText(entry[field],field);
    for(const field of ['submittedAt','createdAt','updatedAt'])if(entry[field]!==undefined)time(entry[field]);
   }
  }
  // 旧版单条 workLog 已确认不再保留，读取时直接丢弃。
  if(todo.workLog!==undefined) delete todo.workLog;
  if(!Array.isArray(todo.comments))throw todoValidation('本机评论格式不正确','comments');
  for(const comment of todo.comments){todoObject(comment,'comments');unique(comments,comment.id,'commentId');todoText(comment.content,'content',{required:true});time(comment.createdAt);if(typeof comment.edited!=='boolean')throw todoValidation('本机评论格式不正确','edited');}
 }
 return state;
}
