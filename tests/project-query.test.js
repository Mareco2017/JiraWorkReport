import test from 'node:test';
import assert from 'node:assert/strict';
import {query} from '../app/ui/project/query.js';
test('TC-017～021 分组按选项 ID，数字 0、空值、同名各自保留',()=>{
 const fields=[{id:'title',type:0},{id:'n',type:2},{id:'x',type:4,options:[{id:'a',name:'苹果'},{id:'b',name:'网页'}]}];
 const rows=[{title:'登录',n:10,x:['a','b']},{title:'登录',n:2,x:['b']},{n:0},{}];
 const view={group:'x',sort:'n',query:'网页'};
 const result=query({fields,rows},view);
 assert.equal(result.total,2);
 assert.deepEqual(result.groups.map(([key,r])=>[key,r.map(x=>x.n)]),[['b',[2,10]],['a',[10]]]);
 assert.equal(query({fields,rows},{...view,group:'n',query:''}).groups.length,4);
});
