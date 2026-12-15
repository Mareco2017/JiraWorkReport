// 页面校验与主进程写入共用。用途由内置 ID 定义，改显示名不改变排期语义。
export const types=['单行文本','多行文本','数字','单项选择','多项选择','日期','超链接','JIRA 工单号'];
export function invalid(message,field){
 throw Object.assign(new Error(message),{code:'PROJECT_VALIDATION',field});
}
export function nameOf(value,field){
 if(typeof value!=='string'||!value.trim())invalid(field==='title'?'请填写需求名称':'请填写名称',field);
 return value.trim();
}
export function defaultFields(id){
 const colors=['#956338','#617086','#437458'];
 return ['需求名称','工单号','优先级','状态','计划开始日期','计划结束日期'].map((label,i)=>{
  const names=i===2?['高','中','低']:i===3?['开发中','待验收','待排期','已排期','已完成']:[];
  const shades=i===2?colors:['#21845e','#956338','#617086','#617086','#437458'];
  return {id:['title','issue','level','status','start','end'][i],label,type:[0,7,3,3,5,5][i],builtin:true,hidden:false,
   options:names.map((name,k)=>({id:id(),name,color:shades[k]}))};
 });
}
export function empty(v){return v==null||v===''||(Array.isArray(v)&&!v.length);}
export function display(f,v){
 if(empty(v))return '';
 if(f.type===4)return v.map(id=>f.options.find(o=>o.id===id)?.name).join('、');
 if(f.type===3)return f.options.find(o=>o.id===v)?.name||'';
 return String(v);
}
export function normalize(f,value){
 const {type,id}=f;
 if(id==='title')value=nameOf(value,id);
 if(value==null||value==='')return type===4?[]:'';
 const fail=msg=>invalid(msg,id);
 if(type===4){
  if(!Array.isArray(value)||value.some(x=>!f.options.some(o=>o.id===x)))fail('请选择有效选项');
  return [...new Set(value)];
 }
 if(type===2){
  if(typeof value!=='number'&&typeof value!=='string'||!String(value).trim()||!Number.isFinite(Number(value)))fail('请填写有效数字');
  return Number(value);
 }
 if(typeof value!=='string')fail('字段值格式有误');
 const s=type===1?value:value.trim();
 if(type===0&&/[\r\n]/.test(s))fail('请填写单行文字');
 if(type===3&&!f.options.some(o=>o.id===s))fail('请选择有效选项');
 if(type===5&&(!/^\d{4}-\d\d-\d\d$/.test(s)||isNaN(Date.parse(s))||new Date(s).toISOString().slice(0,10)!==s))fail('请选择有效日期');
 if(type===6&&(!URL.canParse(s)||!['http:','https:'].includes(new URL(s).protocol)))fail('请填写 HTTP 或 HTTPS 网址');
 if(type===7&&!/^[A-Z][A-Z0-9_]*-\d+$/i.test(s))fail('工单号格式有误，例如 CRM-426');
 return type===7?s.toUpperCase():s;
}
export function checkDates(row){
 if(row.start&&row.end&&row.start>row.end)invalid('结束日期不能早于开始日期','end');
}

// 读取已保存文件时复用编辑校验。格式错误交给存储层显示重试，保留原文件。
export function validateProjects(data){
 const ids=new Set();
 function unique(id){
  if(typeof id!=='string'||!id||ids.has(id))invalid('无效的记录编号');
  ids.add(id);
 }
 if(!Array.isArray(data.projects))invalid('项目列表格式不正确');
 for(const p of data.projects){
  unique(p.id);
  nameOf(p.name);
  if(!Array.isArray(p.fields)||!Array.isArray(p.rows))invalid('项目格式不正确');
  const fields=new Map(p.fields.map(f=>[f.id,f]));
  for(const expected of defaultFields(()=>'')){
   if(fields.get(expected.id)?.type!==expected.type)invalid('默认字段格式不正确');
  }
  for(const f of p.fields){
   if(!f.builtin)unique(f.id);
   nameOf(f.label);
   if(!Number.isInteger(f.type)||!types[f.type]||!Array.isArray(f.options))invalid('字段格式不正确');
   if([3,4].includes(f.type)&&!f.options.length)invalid('缺少选项');
   for(const o of f.options){
    unique(o.id);
    nameOf(o.name);
    if(!/^#[a-f0-9]{6}$/i.test(o.color))invalid('选项颜色不正确');
   }
  }
  for(const r of p.rows){
   unique(r.id);
   nameOf(r.title);
   for(const [key,value] of Object.entries(r))if(key!=='id')normalize(fields.get(key),value);
   checkDates(r);
  }
 }
 return data;
}
