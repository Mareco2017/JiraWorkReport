import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkbenchService} from '../app/service.js';
import {Store} from '../app/store.js';

async function setup(t){
 const root=await mkdtemp(join(tmpdir(),'pm-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root),urls=[];
 const service=new WorkbenchService({store,openExternal:x=>urls.push(x)});
 const call=service.call.bind(service);
 const {project:p}=await call('projectCreate',{name:'星桥'});
 const projectId=p.id,run=(c,d={})=>call(c,{projectId,...d});
 const save=changes=>run('requirementSave',{changes});
 return {run,call,p,store,save,urls,projectId,root};
}
test('TC-001/006-016 项目隔离、校验及顺序',async t=>{
 const {run,call,p,save,projectId}=await setup(t);
 const b=(await call('projectCreate',{name:'B'})).project;
 assert.equal(p.fields.length,6);
 await assert.rejects(save({title:' '}));
 await run('projectFieldSave',{field:{type:2,label:'分值'}});
 const f=(await run('projectLoad')).project.fields.at(-1);
 await assert.rejects(save({title:'x',[f.id]:'abc'}));
 const {project}=await save({title:'x',[f.id]:0,end:'2027-03-18'});
 assert.equal(project.rows[0][f.id],0);
 await assert.rejects(run('requirementSave',{id:project.rows[0].id,changes:{start:'2027-03-19'}}));
 await assert.rejects(run('projectFieldSave',{field:{...f,type:0}}));
 await assert.rejects(run('projectReorder',{ids:[b.id,b.id]}));
 await run('projectReorder',{ids:[b.id,projectId]});
 assert.equal((await call('projectLoad')).project.fields.length,6);
 await run('projectFieldDelete',{id:f.id});
 assert.equal((await run('projectLoad')).project.rows[0][f.id],undefined);
});
test('TC-003/004/030-037/041-045 原子加入、删除与重建',async t=>{
 const {store,root,run,call,p,save}=await setup(t);
 const row=(await save({title:'甲',issue:'crm-456',level:p.fields[2].options[0].id,end:'2027-03-18'})).project.rows[0];
 const file=join(root,'projects.json'),raw=await readFile(file,'utf8');
 const add=()=>run('requirementAddTodo',{id:row.id});
 const [a,b]=await Promise.all([add(),add()]);
 assert.equal(a.todo.id,b.todo.id);
 const todoId=a.todo.id;
 await call('todoUpdate',{id:todoId,changes:{title:'执行甲',sourceRequirementId:'fake'}});
 await call('todoCommentCreate',{todoId,content:'记录'});
 await call('todoComplete',{id:todoId});
 assert.deepEqual((await add()).todo,{id:todoId,title:'执行甲',done:true});
 const {state}=await call('todoLoad');
 assert.equal(state.todos.length,1);
 assert.equal(state.todos[0].priority,'高');
 assert.equal(state.todos[0].dueDate,row.end);
 assert.ok(!('sourceRequirementId' in state.todos[0]));
 assert.equal((await store.loadPersonalTodos()).todos[0].sourceRequirementId,row.id);
 assert.equal(await readFile(file,'utf8'),raw);
 await call('todoDelete',{id:todoId});
 assert.deepEqual((await run('projectLoad')).links,{});
 assert.notEqual((await add()).todo.id,todoId);
 const before=await store.loadPersonalTodos();
 await run('projectDelete');
 assert.deepEqual(await store.loadPersonalTodos(),before);
 assert.equal((await run('projectLoad')).project,null);
});
test('TC-027-029 站点路径和工单限制',async t=>{
 const {run,store,urls}=await setup(t);
 const open=value=>run('requirementOpenLink',{type:7,value});
 await assert.rejects(open('CRM-456'),/链接与配置/);
 await store.saveConfig({jira:{url:'https://example.org/base/',projectKey:'TEAM'}});
 await open(' crm-456 ');
 await assert.rejects(open('CRM-4/z'));
 await assert.rejects(run('requirementOpenLink',{type:6,value:'file:///home'}));
 assert.deepEqual(urls,['https://example.org/base/browse/CRM-456']);
});
test('TC-042 两侧读取错误互不覆盖',async t=>{
 const {root,run,call,save}=await setup(t);
 await writeFile(join(root,'personal-todos.json'),'broken');
 assert.ok((await run('projectLoad')).linkError);
 await save({title:'甲'});
 await writeFile(join(root,'projects.json'),'{');
 await assert.rejects(run('projectLoad'));
 await assert.rejects(call('todoLoad'));
});

test('TC-011～014/018 选项改名换色后保留引用，在用不可删',async t=>{
 const {p,run,save}=await setup(t);
 const field=p.fields.find(f=>f.id==='status');
 const id=field.options[0].id;
 await save({title:'多选',status:id});
 field.options[0].name='实现中';field.options[0].color='#0385aa';
 const {project}=await run('projectFieldSave',{field});
 assert.equal(project.rows[0].status,id);
 assert.equal(project.fields[3].custom,true);
 field.options.shift();
 await assert.rejects(run('projectFieldSave',{field}),/使用/);
 await run('projectFieldSave',{field:{label:'平台',type:4,options:[{name:'苹果',color:'#ffffff'}]}});
 const f=(await run('projectLoad')).project.fields.at(-1);
 const key=f.options[0].id;
 assert.deepEqual((await save({title:'多选',[f.id]:[key,key]})).project.rows[1][f.id],[key]);
 await assert.rejects(save({title:'错误',[f.id]:[id]}));
});
test('TC-041 数据归属与按命令读写计数',async t=>{
 const {store,run,call,save}=await setup(t);
 const calls=[];
 for(const method of ['loadProjects','updateProjects','loadPersonalTodos','updatePersonalTodos']){
  const original=store[method].bind(store);
  store[method]=(...args)=>{calls.push(method);return original(...args);};
 }
 const check=(...expected)=>assert.deepEqual(calls.splice(0),expected);
 const {project}=await save({title:'隔离'});
 check('updateProjects');
 await run('projectLoad');check('loadProjects','loadPersonalTodos');
 const id=project.rows[0].id;
 const {todo}=await run('requirementAddTodo',{id});
 check('loadProjects','updatePersonalTodos');
 await call('todoAddWorkLog',{todoId:todo.id,workLog:{hours:1,day:'2026-12-10'}});
 check('updatePersonalTodos');
 await run('requirementDelete',{id});check('updateProjects');
 assert.equal((await call('todoLoad')).state.todos[0].workLogs.length,1);
 check('loadPersonalTodos');
});
test('TC-042/043 损坏的字段与日期不能覆盖、保存失败恢复原文件',async t=>{
 const {store,root,run,save}=await setup(t);
 const data=await store.loadProjects();
 const file=join(root,'projects.json');
 await assert.rejects(save({title:'越界',start:'2027-02-30'}));
 await assert.rejects(store.updateProjects(s=>{s.projects=[];throw Error('cancel');}));
 assert.deepEqual(await store.loadProjects(),data);
 data.projects[0].rows.push({title:'异常',id:'a',start:'invalid'});
 await writeFile(file,JSON.stringify(data));
 await assert.rejects(run('projectLoad'));
 await assert.rejects(save({title:'不能覆盖'}));
 assert.deepEqual(JSON.parse(await readFile(file)),data);
});

test('TC-060/062 需求校验与未配置工单的提示符合确认稿',async t=>{
 const {run,save}=await setup(t);
 await assert.rejects(save({title:' '}),/请填写需求名称/);
 await assert.rejects(save({title:'A',issue:'CRM426'}),/工单号格式有误，例如 CRM-426/);
 await assert.rejects(run('requirementOpenLink',{type:7,value:'CRM-426'}),/未配置 JIRA 站点，请前往「链接与配置」设置。/);
});
test('名称保持必显，其他内置字段和自定义字段均能保存到首列',async t=>{
 const {run,p}=await setup(t);
 const {project}=await run('projectFieldSave',{field:{type:0,label:'模块'}});
 const custom=project.fields.at(-1).id;
 const ids=[custom,'issue','title',...p.fields.slice(2).map(f=>f.id)];
 await run('projectFieldReorder',{ids,hidden:['title']});
 const {fields}=(await run('projectLoad')).project;
 assert.deepEqual(fields.map(f=>f.id),ids);
 assert.equal(fields[2].hidden,false);
 await assert.rejects(run('projectFieldReorder',{ids:ids.slice(1),hidden:[]}),/顺序必须完整/);
});
