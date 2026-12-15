import {display} from '../../project-fields.js';
import {esc,dateText} from './controls.js';

export function timeline({pool,current,task,linked,action,band,save,render,toast,notice,signal,$}){
const today=new Date().toLocaleDateString('sv-SE');
const serial=d=>Date.parse(d)/86400000;
const iso=n=>new Date(n*86400000).toISOString().slice(0,10);
let first,last,initialDay;
const unit=()=>pool.querySelector('.grid-day').getBoundingClientRect().width;

function bar(r){
 const {start,end}=r;
 const status=display(current().fields.find(f=>f.id==='status'),r.status);
 if(!start&&!end)return '';
 const title=esc(r.title+(status?' · '+status:'')+' · '+(start||'开始日待定')+' 至 '+(end||'结束日待定'));
 const x=serial(start||end)-first;
 if(!start||!end)return `<svg viewBox="0 0 14 20" class="time-flag ${end?'end':'start'}" style="--pos:${x}" role="img" aria-label="${title}"><title>${title}</title><path d="M1 1v18M1 2l12 6-12 6z" fill="currentColor"/></svg>`;
 const css=({已排期:'future',待排期:'future',已完成:'done',待验收:'reviewing'})[status]||'';
 return `<div class="task-bar ${css}" role="img" title="${title}" aria-label="${title}" style="--pos:${x};--days:${serial(end)-serial(start)+1}"><i data-edge="left"></i><i data-edge="right"></i></div>`;
}
function positionDays(){
 if(!pool.querySelector('.grid-day'))return;
 pool.scrollLeft=(initialDay-first)*unit();monthLabel();
}
function monthLabel(){
 const month=pool.querySelector('.month-label');
 // 离开工作区后可能仍有未派发的滚动事件，此时时间列已经没有宽度。
 if(!month||signal.aborted||!pool.clientWidth)return;
 const left=first+Math.floor(pool.scrollLeft/unit()+.01);
 const right=Math.min(last,left+Math.floor((pool.clientWidth-300)/unit())-1);
 const label=n=>iso(n).slice(0,7).replace('-','年')+'月';
 month.textContent=label(left)+(label(left)===label(right)?'':' – '+label(right));
}
pool.addEventListener('scroll',monthLabel,{signal});
window.addEventListener('resize',monthLabel,{signal});
// 将需求状态和资料链接放在名称下方，待办状态仍只显示个人事项进展。
function metadata(r){
 const state=task(r)?.done&&r.status?'<span class="clip" title="需求状态：'+esc(display(current().fields.find(f=>f.id==='status'),r.status))+'">'+esc(display(current().fields.find(f=>f.id==='status'),r.status))+'</span>':'';
 const links=current().fields.filter(f=>f.type===6&&r[f.id]).map(f=>
  `<button class="quiet-link" data-type="6" data-link="${r.id}" data-field="${f.id}" title="${esc(f.label+' · '+r[f.id])}">资料 ↗</button>`).join('');
 return `<div class="task-meta">${r.issue?`<button class="quiet-link issue" data-link="${r.id}" data-field="issue" data-type="7">${esc(r.issue)}</button>`:''}${state}${links}</div>`;
}
function draw(groups){
 const prev=pool.querySelector('.grid-day')?first+pool.scrollLeft/unit():null;
 const dates=groups.flatMap(([,rows])=>rows.flatMap(r=>[r.start,r.end])).filter(Boolean).map(serial);
 const min=dates.length?Math.min(...dates):serial(today),max=dates.length?Math.max(...dates):serial(today)+10;
 first=Math.min(serial(iso(min).slice(0,7)+'-01'),min-5);
 last=Math.max(first+30,max+10);
 // 仅有结束日时，标记左侧留出可补排的日期。
 const needsSpace=groups.some(([,rows])=>rows.some(r=>!r.start&&r.end===iso(min)));
 initialDay=min-(needsSpace?5:2);
 const grid=header=>Array.from({length:last-first+1},(_,i)=>{
  const n=first+i,d=iso(n),w=new Date(d).getUTCDay();
  return `<div title="${d}" class="grid-day ${w===0||w===6?'weekend':''} ${d===today?'today':''}">${header?'<small>'+'日一二三四五六'[w]+'</small>'+Number(d.slice(-2)):''}</div>`;
 }).join('');
 const cells=grid(false);
 const content=groups.map(([name,rows])=>(current().group?`<div class="band">${band(name,rows.length)}</div>`:'')+rows.map(r=>{
  const mode=r.start?(r.end?'move-range':'extend-start'):(r.end?'extend-end':'draw-range');
  return `<div class="time-row"><div class="task-column"><div><button class="req-name" data-id="${r.id}" title="${esc(r.title)}">${esc(r.title)}</button>${metadata(r)}</div><div class="task-state">${linked(r)}</div>${action(r)}</div><div class="track" data-row="${r.id}" data-mode="${mode}">${cells}${bar(r)}</div></div>`;
 }).join('')).join('');
 pool.innerHTML=`<div class="timeline"><div class="time-row time-header"><div class="task-column"><span>需求名称</span><span>待办状态</span><span>操作</span></div><div><span class="month-label"></span><div class="track">${grid(true)}</div></div></div>${content}</div>`;
 if(prev===null||prev<first||prev>last)positionDays();
 else{pool.scrollLeft=(prev-first)*unit();monthLabel();}
}
function resetDrag(){
 pool.querySelectorAll('.ghost,.drag-hint').forEach(el=>el.remove());
 pool.querySelectorAll('.selected-day').forEach(el=>el.classList.remove('selected-day'));
 pool.querySelectorAll('.dragging').forEach(el=>el.classList.remove('dragging'));
}
function highlight(track,a,b){
 const u=unit(),x=(a-first)*u;
 track.parentElement.classList.add('dragging');
 track.insertAdjacentHTML('beforeend',`<span class="ghost" style="left:${x+2}px;width:${(b-a+1)*u-4}px"></span><span class="drag-hint">${dateText(iso(a))} – ${dateText(iso(b))}</span>`);
 const hint=track.querySelector('.drag-hint');
 hint.style.left=Math.max(pool.scrollLeft,Math.min(x,pool.scrollLeft+pool.clientWidth-312-hint.offsetWidth))+'px';
 for(const parent of [track,pool.querySelector('.time-header .track')]){
  for(let d=a;d<=b;d++)parent.children[d-first]?.classList.add('selected-day');
 }
}
function invalid(){
 notice('结束日期不能早于开始日期，已保留原排期。');
}

async function saveRange(r,a,b){
 try{
  await save('requirementSave',{id:r.id,changes:{start:iso(a),end:iso(b)}});
  if(!signal.aborted){render();toast('排期已更新');}
 }catch{
  if(!signal.aborted)notice('排期保存失败，已恢复原日期。','重试',()=>saveRange(r,a,b));
 }
}
// 捕获时间行，拖动时仅预览日期。松手才改动同一需求，所有分组统一重绘。
pool.onpointerdown=e=>{
 const track=e.target.closest('.track[data-row]');
 if(!track||e.button!==0)return;
 const mode=e.target.dataset.edge?'resize-'+e.target.dataset.edge:track.dataset.mode;
 if(mode==='move-range'&&!e.target.closest('.task-bar'))return;
 if(mode.startsWith('extend')&&!e.target.closest('.time-flag'))return;
 e.preventDefault();resetDrag();$('#notice')?.remove();
 const r=current().rows.find(row=>row.id===track.dataset.row);
 const origin=e.clientX,u=unit(),anchor=first+Math.floor((origin-track.getBoundingClientRect().left)/u);
 const start=serial(r.start),end=serial(r.end);
 let a=start,b=end,moved=false;
 track.setPointerCapture(e.pointerId);
 track.onpointermove=move=>{
  const dx=Math.round((move.clientX-origin)/u);
  if(!moved&&Math.abs(move.clientX-origin)<3)return;
  moved=true;
  const pointer=Math.max(first,Math.min(last,anchor+dx));
  if(mode==='draw-range'){a=Math.min(anchor,pointer);b=Math.max(anchor,pointer);}
  if(mode==='extend-start')b=Math.max(first,Math.min(last,start+dx));
  if(mode==='extend-end')a=Math.max(first,Math.min(last,end+dx));
  if(mode==='resize-left')a=Math.max(first,Math.min(last,start+dx));
  if(mode==='resize-right')b=Math.max(first,Math.min(last,end+dx));
  if(mode==='move-range'){
   const delta=Math.max(first-start,Math.min(last-end,dx));a=start+delta;b=end+delta;
  }
  resetDrag();
  if(a<=b)for(const target of pool.querySelectorAll('.track[data-row]')){if(target.dataset.row===r.id)highlight(target,a,b);}
 };
 function stop(){
  track.onpointermove=track.onpointerup=track.onpointercancel=null;resetDrag();
 }
 track.onpointercancel=()=>{stop();};
 track.onpointerup=()=>{
  stop();
  if(!moved)return;
  if(a>b)return invalid();
  saveRange(r,a,b);
 };
};

return {draw,positionDays};
}
