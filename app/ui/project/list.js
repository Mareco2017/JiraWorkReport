import {bindColumnResize} from '../columns.js';
import {display} from '../../project-fields.js';
import {esc,dateText,chip} from './controls.js';

function cell(r,f,linked,action){
 const value=r[f.id],v=esc(display(f,value));
 if(f.id==='task')return linked(r);
 if(f.id==='action')return action(r);
 if(f.id==='title')return `<button class="req-name" title="${v}" data-id="${r.id}">${v}</button>`;
 if(!v)return '<span class="unset">—</span>';
 if([6,7].includes(f.type))return `<button class="quiet-link issue" title="${v}" data-link="${r.id}" data-field="${f.id}" data-type="${f.type}">${v}</button>`;
 if(f.type===5)return `<span class="clip" title="${v}">${dateText(value)}</span>`;
 if([3,4].includes(f.type)){
  if(f.id==='level'&&!f.custom)return `<span class="priority-label ${({高:'high',中:'medium',低:'low'})[v]}">${v}</span>`;
  if(f.id==='status'&&!f.custom)return `<span class="status-badge ${({开发中:'progress',已完成:'done',待验收:'reviewing'})[v]||''}">${v}</span>`;
  return [value].flat().map(id=>{
   const {name,color}=f.options.find(o=>o.id===id);
   return chip(name,color);
  }).join(' ');
 }
 return `<span class="clip" title="${v}">${v}</span>`;
}
const dims={title:[208,90],issue:[128,64],level:[90,56],status:[104,68],start:[128,72],end:[128,72],task:[112,80],action:[92,80]};
const customWidth=126;

// 可见列只在列表出口筛选。查询、分组、详情仍使用完整的项目字段。
export function buildListColumns(fields){
 const visible=fields.filter(f=>!f.hidden);
 visible.push({id:'task',label:'待办状态'},{id:'action',label:'操作'});
 return visible.map((f,i)=>{
  const [width,min]=dims[f.id]||[customWidth,56];
  const pin=i===0?'left':f.id==='action'?'right':'';
  return {...f,width,min,pin};
 });
}
const total=widths=>widths.reduce((sum,w)=>sum+w,0);
const middleSpace=widths=>Math.min(customWidth,total(widths.slice(1,-1)));

// 只限制两端固定列，留出至少一个中间字段的阅读空间。窗口缩小时不改写偏好。
export function layoutWidths(columns,saved,available){
 const widths=columns.map(c=>saved[c.id]??c.width),last=widths.length-1;
 const budget=available-middleSpace(widths);
 widths[0]=Math.max(columns[0].min,Math.min(widths[0],budget-widths[last]));
 widths[last]=Math.max(columns[last].min,Math.min(widths[last],budget-widths[0]));
 return widths;
}

function bindListLayout(pool,table,columns,saved,scrollLeft,commit){
 const cols=table.querySelectorAll('col'),last=columns.length-1;
 let widths;
 function edges(){
  table.classList.toggle('more-left',pool.scrollLeft>0.5);
  table.classList.toggle('more-right',pool.scrollLeft<pool.scrollWidth-pool.clientWidth-0.5);
 }
 function layout(){
  const available=pool.clientWidth;
  widths=layoutWidths(columns,saved,available);
  // 少列时把尾部空白放在待办状态右侧，把手仍对准字段自身的边缘。
  const used=total(widths),gap=Math.max(0,available-used);
  table.style.width=(used+gap)+'px';
  table.style.setProperty('--tail-gap',gap+'px');
  cols.forEach((col,i)=>col.style.width=(widths[i]+(i===last-1?gap:0))+'px');
  pool.style.setProperty('--pin-left',widths[0]+'px');
  pool.style.setProperty('--pin-right',widths[last]+'px');
  updateAria(widths);
  edges();
 }
 const updateAria=bindColumnResize(table,()=>widths,(i,initial,dx)=>{
  // 操作列锚定右边，抓住的是左边界，其余列抓右边界。
  let target=initial[i]+(i===last?-dx:dx);
  if(i===0||i===last)target=Math.min(target,pool.clientWidth-middleSpace(initial)-initial[last-i]);
  saved[columns[i].id]=Math.max(columns[i].min,target);
  layout();
  if(i===last-1)pool.scrollLeft=pool.scrollWidth;
 },commit);
 layout();
 pool.scrollLeft=scrollLeft;edges();
 const observer=new ResizeObserver(layout);
 observer.observe(pool);
 pool.addEventListener('scroll',edges);
 return ()=>{
  observer.disconnect();
  pool.removeEventListener('scroll',edges);
  pool.style.removeProperty('--pin-left');
  pool.style.removeProperty('--pin-right');
 };
}

export function drawList(groups,{pool,current,linked,action,band,saveWidths}){
 const p=current(),columns=buildListColumns(p.fields);
 const pin=c=>c.pin?' data-pin="'+c.pin+'"':'';
 const cols='<col>'.repeat(columns.length);
 const head=columns.map(c=>{
  const grip=`<span class="col-grip" role="separator" tabindex="0" aria-label="调整${esc(c.label)}列宽" aria-orientation="vertical" aria-valuemin="${c.min}"></span>`;
  const name=esc(c.label);
  return `<th scope="col"${pin(c)}><span class="col-label" title="${name}">${name}</span>${grip}</th>`;
 }).join('');
 const content=groups.map(([label,rows])=>(p.group?`<tr class="band"><td colspan="${columns.length}">${band(label,rows.length)}</td></tr>`:'')+
  rows.map(r=>'<tr>'+columns.map(f=>`<td${pin(f)} class="${f.id==='task'?'task-state':f.type===5?'date-cell':''}">${cell(r,f,linked,action)}</td>`).join('')+'</tr>').join('')).join('');
 const x=pool.scrollLeft;
 pool.innerHTML=`<table class="todo-table" aria-label="项目需求"><colgroup>${cols}</colgroup><thead><tr>${head}</tr></thead><tbody>${content}</tbody></table>`;
 return bindListLayout(pool,pool.querySelector('table'),columns,p.widths,x,()=>saveWidths(p));
}
