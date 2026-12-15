import test from 'node:test';
import assert from 'node:assert/strict';
import {buildListColumns,layoutWidths} from '../app/ui/project/list.js';

const fields=['title','status','issue','start','end','level','custom'].map(id=>({id,label:id}));
test('字段顺序只决定业务列，系统列独立，隐藏不清除字段',()=>{
 const draft=fields.map(f=>({...f,hidden:f.id==='issue'}));
 const cols=buildListColumns(draft);
 assert.deepEqual(cols.map(c=>c.id),['title','status','start','end','level','custom','task','action']);
 assert.deepEqual(cols.filter(c=>c.pin).map(c=>c.pin),['left','right']);
 assert.equal(draft.length,7);
 assert.deepEqual(buildListColumns([fields[0]]).map(c=>c.id),['title','task','action']);
});
test('窗口缩窄时给中间字段保留空间，目标宽度按 ID 恢复',()=>{
 const cols=buildListColumns(fields),saved={title:440,action:100,issue:185};
 const narrow=layoutWidths(cols,saved,576);
 assert.equal(narrow[0]+narrow.at(-1),450);
 assert.equal(narrow[2],185);
 assert.equal(layoutWidths(cols,saved,976)[0],440);
 assert.equal(layoutWidths(buildListColumns([fields[0]]),{title:150},576)[0],150);
 assert.deepEqual(saved,{title:440,action:100,issue:185});
});
test('按可见位置固定首列，切换顺序后宽度跟着字段走',()=>{
 const cols=buildListColumns([{...fields[1],hidden:true},fields[2],fields[0]]);
 assert.deepEqual(cols.filter(c=>c.pin).map(c=>c.id),['issue','action']);
 assert.deepEqual(layoutWidths(cols,{title:182,issue:135},736).slice(0,2),[135,182]);
});
