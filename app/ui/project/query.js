import {display,empty} from '../../project-fields.js';
const order=new Intl.Collator('zh-CN',{numeric:true});

// 先计算唯一结果，再展开多选项。同一需求行始终引用同一个对象。
export function query({fields,rows},{query,sort,desc,group}){
 const word=query.trim().toLowerCase();
 const result=rows.filter(r=>!word||fields.some(f=>display(f,r[f.id]).toLowerCase().includes(word)));
 const f=fields.find(f=>f.id===sort);
 if(f)result.sort((a,b)=>{
  const x=a[sort],y=b[sort];
  if(empty(x)||empty(y))return Number(empty(x))-Number(empty(y));
  const diff=f.type===2?x-y:order.compare(display(f,x),display(f,y));
  return desc?-diff:diff;
 });
 const groups=new Map();
 for(const row of result){
  const raw=row[group];
  for(const key of empty(raw)?['']:[raw].flat()){
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key).push(row);
  }
 }
 return {groups:[...groups],total:result.length};
}
