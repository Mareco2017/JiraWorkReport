import test from 'node:test';
import assert from 'node:assert/strict';
import {JiraClient} from '../app/jira.js';

const user={name:'alice',key:'JIRAUSER1',timeZone:'Asia/Shanghai'};
function response(body,status=200){return {ok:status>=200&&status<300,status,headers:new Headers({'content-type':'application/json'}),json:async()=>body};}
function fixture(routes){const calls=[];return {calls,request:async (url,options)=>{calls.push({url:String(url),...options});const item=routes[new URL(url).pathname];if(!item)throw Error('unexpected '+url);return response(item);}};}

test('TC-019 Basic auth verifies myself and types, and deprecated names remain excluded even when removed is false',async()=>{
 const api=fixture({'/rest/api/2/myself':user,'/rest/api/2/project/DEMO':{id:'10000',key:'DEMO'},'/rest/tempo-core/1/work-attribute':[{id:3,key:'_产品工时类型_',name:'产品工时类型',type:'STATIC_LIST',values:[{name:'需求分析',value:'需求分析会议',removed:false},{name:'例会（作废）',value:'例会',removed:false}]}]});
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'example-token',request:api.request});
 const result=await client.connect();
 assert.equal(result.user.key,user.key);
 assert.equal(result.project.key,'DEMO');
 assert.deepEqual(result.types.map(t=>[t.name,t.value]),[['需求分析','需求分析会议']]);
 assert.equal(api.calls[0].headers.Authorization,'Basic '+Buffer.from('alice:example-token').toString('base64'));
 assert.equal(api.calls[0].redirect,'manual');
});

test('TC-019 refuses redirect and HTML login pages and does not expose returned tokens in messages',async()=>{
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'example-token',request:async()=>response({},302)});
 await assert.rejects(client.connect(),{code:'REDIRECT'});
 const html=new JiraClient({url:'https://jira.example.test',username:'alice',token:'example-token',request:async()=>({ok:true,status:200,headers:new Headers({'content-type':'text/html'}),text:async()=>'<html>login</html>'})});
 await assert.rejects(html.connect(),{code:'INVALID_RESPONSE'});
});

test('TC-029 work date conversion preserves midnight in account time zone',async()=>{
 const {workdayStart,worklogDay}=await import('../app/jira.js');
 assert.equal(workdayStart('2024-02-29','Asia/Shanghai'),'2024-02-29T00:00:00.000+08:00');
 assert.equal(worklogDay('2024-02-28T16:01:00Z','Asia/Shanghai'),'2024-02-29');
});

test('TC-005 Tempo creation sends the storage value and verifies the resulting worklog instead of trusting the response',async()=>{
 const calls=[];
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async(url,options)=>{
   calls.push({url,options});
   const path=new URL(url).pathname;
   if(options.method==='POST')return response([{originId:701}],201);
   if(path.endsWith('/worklog'))return response({total:1,worklogs:[{id:'701',author:{key:'JIRAUSER1'},started:'2024-02-15T00:00:00+0800',timeSpentSeconds:1800,comment:'事项'}]});
   return response({attributes:{'_产品工时类型_':{value:'需求分析会议'}}});
 }});
 client.identity=user;client.types=[{id:3,key:'_产品工时类型_',name:'需求分析',value:'需求分析会议'}];
 const saved=await client.submitWorklog({day:'2024-02-15',title:'事项',seconds:1800,targetId:'101',targetKey:'DEMO-101',type:'需求分析'});
 assert.equal(saved.id,'701');const body=JSON.parse(calls[0].options.body);assert.equal(body.attributes['_产品工时类型_'].value,'需求分析会议');assert.equal(body.started,'2024-02-15');assert.equal(body.remainingEstimate,undefined);assert.equal(body.worker,'alice');
});

test('TC-018 field rejection is actionable and uncertain server write failure cannot be blindly retried',async()=>{
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async()=>response({},400)});
 await assert.rejects(client.createIssue({}),{code:'FIELDS',uncertain:false});
 const failure=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async()=>response({},503)});
 await assert.rejects(failure.createIssue({}),{code:'REMOTE',uncertain:true});
});

test('TC-018 failed read is retryable without claiming an uncertain remote write',async()=>{
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async()=>{throw Error('offline');}});
 await assert.rejects(client.getIssue('DEMO-1'),{code:'NETWORK',uncertain:false});
});

test('worklog deletion uses Tempo on the authenticated origin and accepts its empty 204 response',async()=>{
 const calls=[];
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async(url,options)=>{
  calls.push({url,options});return response(null,204);
 }});
 assert.equal(await client.deleteWorklog('701'),null);
 assert.equal(calls.length,1);assert.equal(calls[0].url,'https://jira.example.test/rest/tempo-timesheets/4/worklogs/701');
 assert.equal(calls[0].options.method,'DELETE');assert.equal(calls[0].options.body,undefined);
 assert.equal(calls[0].options.headers.Authorization,'Basic '+Buffer.from('alice:sample').toString('base64'));
 assert.equal(calls[0].options.redirect,'manual');
});

test('a rejected worklog deletion preserves the permission error without claiming an uncertain outcome',async()=>{
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async()=>response({},403)});
 await assert.rejects(client.deleteWorklog('701'),{code:'PERMISSION',uncertain:false});
});

test('lost or failed DELETE responses are uncertain while GET and POST keep their established semantics',async()=>{
 for(const method of ['GET','POST','DELETE']){
  const network=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async()=>{throw Error('offline');}});
  await assert.rejects(network.call('/rest/tempo-timesheets/4/worklogs/701',{method}),{code:'NETWORK',uncertain:method!=='GET'});
  const server=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async()=>response({},503)});
  await assert.rejects(server.call('/rest/tempo-timesheets/4/worklogs/701',{method}),{code:'REMOTE',uncertain:method!=='GET'});
 }
});

test('worklog editing updates the same Tempo ID with only the three editable fields',async()=>{
 for(const status of [200,204]){
  const calls=[];
  const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async(url,options)=>{
   calls.push({url,options});return response(status===204?null:{originId:701},status);
  }});
  const result=await client.updateWorklog('701',{title:'调整后的事项',day:'2024-02-16',seconds:5400,hours:1.5,type:'UI设计',task:'UI设计',worker:'OTHER',originTaskId:'999',remainingEstimate:0,attributes:{ignored:true}});
  assert.deepEqual(result,status===204?null:{originId:701});
  assert.equal(calls.length,1);assert.equal(calls[0].url,'https://jira.example.test/rest/tempo-timesheets/4/worklogs/701');
  assert.equal(calls[0].options.method,'PUT');
  assert.deepEqual(JSON.parse(calls[0].options.body),{comment:'调整后的事项',started:'2024-02-16',timeSpentSeconds:5400});
  assert.equal(calls[0].options.headers.Authorization,'Basic '+Buffer.from('alice:sample').toString('base64'));
  assert.equal(calls[0].options.redirect,'manual');
 }
});

test('a rejected worklog edit preserves the permission error as a definite failure',async()=>{
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async()=>response({},403)});
 await assert.rejects(client.updateWorklog('701',{title:'事项',day:'2024-02-15',seconds:1800}),{code:'PERMISSION',uncertain:false});
});

test('lost or failed PUT responses require readback instead of assuming no remote update',async()=>{
 const network=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async()=>{throw Error('offline');}});
 await assert.rejects(network.call('/rest/tempo-timesheets/4/worklogs/701',{method:'PUT'}),{code:'NETWORK',uncertain:true});
 const server=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async()=>response({},503)});
 await assert.rejects(server.call('/rest/tempo-timesheets/4/worklogs/701',{method:'PUT'}),{code:'REMOTE',uncertain:true});
});

test('monthly search finds a story by exact key and title while keeping project and owner filters',async()=>{
 const queries=[];
 const raw={id:'300',key:'DEMO-300',fields:{summary:'2026年11月综合工时',issuetype:{id:'10001'},project:{key:'DEMO'},assignee:{name:'alice',key:'JIRAUSER1'},subtasks:[]}};
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async url=>{
  const jql=new URL(url).searchParams.get('jql');queries.push(jql);
  const acceptsStory=/issuetype in \(10001,\s*10002,\s*10100\)/.test(jql);
  return response({total:acceptsStory?1:0,issues:acceptsStory?[raw]:[]});
 }});
 client.identity={name:'alice',key:'JIRAUSER1'};
 for(const query of ['DEMO-300','2026年11月综合工时','']){
  const rows=await client.searchMonthly(query);assert.equal(rows[0]?.key,'DEMO-300');
 }
 assert(queries.every(jql=>jql.includes('project = "DEMO"')&&jql.includes('assignee = "alice"')));
 assert(queries[0].includes('key = "DEMO-300"'));
 assert(queries[1].includes('summary ~ "2026年11月综合工时"'));
 assert(queries[2].includes('summary ~ "工时"'));
});

test('需求工单搜索和直接选单采用同一组类型，内部优化从项目清单取得',async()=>{
 const queries=[];
 const types=[['10001','故事'],['10100','新功能'],['10002','任务'],['11300','平台机制'],['12901','内部优化'],['10004','缺陷']];
 const issue=([id,name],index)=>({id:String(index),key:'DEMO-'+index,fields:{summary:name,issuetype:{id,name},project:{key:'DEMO'}}});
 const issues=types.map(issue);
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async address=>{
  const url=new URL(address);
  if(url.pathname.endsWith('/project/DEMO'))return response({issueTypes:types.map(([id,name])=>({id,name}))});
  if(url.pathname.endsWith('/search')){
   const jql=url.searchParams.get('jql');queries.push(jql);
   const allowed=jql.match(/issuetype in \(([^)]+)\)/)[1].split(',');
   const rows=issues.filter(row=>allowed.includes(row.fields.issuetype.id));
   return response({total:rows.length,issues:rows});
  }
  return response(issues[Number(url.pathname.at(-1))]);
 }});
 assert.deepEqual((await client.searchIssues('优化')).map(row=>row.typeId),types.slice(0,5).map(([id])=>id));
 await client.searchIssues('DEMO-4');
 assert.match(queries[0],/summary ~ "优化"/);
 assert.match(queries[1],/key = "DEMO-4"/);
 for(const row of issues.slice(0,5))assert.equal((await client.getWorklogParent(row.key)).key,row.key);
 await assert.rejects(client.getWorklogParent('DEMO-5'),{code:'TARGET'});
});

test('子任务只读查询限定父单及本人，并保留完整标题和状态',async()=>{
 const child=(id,assignee)=>({id,key:'DEMO-'+id,fields:{summary:'开发协同及验收',assignee,status:{statusCategory:{key:'done'}}}});
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async(address,options)=>{
  const query=new URL(address).searchParams;
  assert.equal(options.method,'GET');
  assert.match(query.get('jql'),/project = "DEMO" AND parent = "DEMO-8" AND assignee = currentUser\(\)/);
  assert.match(query.get('fields'),/assignee,status/);
  return response({total:3,issues:[child('1',user),child('2',{name:'bob'}),child('3',null)]});
 }});
 assert.deepEqual((await client.listOwnSubtasks('DEMO-8')).map(row=>[row.key,row.title,row.statusCategory]),[['DEMO-1','开发协同及验收','done']]);
});

test('创建工单的 400 保留字段与短原因，同时隐藏连接凭据',async()=>{
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async()=>response({
  errors:{reporter:'该字段无法设置',customfield_13801:'选项无效'},
  errorMessages:['详细信息 sample']
 },400)});
 await assert.rejects(client.createIssue({}),error=>error.code==='FIELDS'&&
  /报告人：该字段无法设置/.test(error.message)&&/业务线：选项无效/.test(error.message)&&!error.message.includes('sample'));
});

test('收到创建编号时先记录，再尝试读取工单详情',async()=>{
 const order=[];
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async(url,options)=>{
  if(options.method==='POST')return response({key:'DEMO-9'},201);
  order.push('get');return response({},503);
 }});
 await assert.rejects(client.createIssue({},async key=>order.push(key)),{code:'UNCERTAIN'});
 assert.deepEqual(order,['DEMO-9','get']);
});

test('新批次连接刷新项目启用的父单类型',async()=>{
 let projectReads=0;
 const client=new JiraClient({url:'https://jira.example.test',username:'alice',token:'sample',request:async url=>{
  const path=new URL(url).pathname;
  if(path.endsWith('/myself'))return response(user);
  if(path.endsWith('/project/DEMO'))return response({id:'1',key:'DEMO',issueTypes:++projectReads===1?[]:[{id:'12700',name:'内部优化'}]});
  if(path.endsWith('/work-attribute'))return response([{id:1,key:'_产品工时类型_',values:[]}]);
  return response({id:'9',key:'DEMO-9',fields:{project:{key:'DEMO'},issuetype:{id:'12700'}}});
 }});
 await client.connect();
 await assert.rejects(client.getWorklogParent('DEMO-9'),{code:'TARGET'});
 await client.connect();
 assert.equal((await client.getWorklogParent('DEMO-9')).key,'DEMO-9');
 assert.equal(projectReads,2);
});
