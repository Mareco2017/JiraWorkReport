// 待办首次调宽前沿用响应式布局。调宽时记下六列的实际宽度，避免浏览器用首列补差。
export function configureColumns(table,columns,saved,commit){
 const cols=table.querySelectorAll('col');
 const widths=()=>Array.from(table.rows[0].cells,cell=>cell.getBoundingClientRect().width);
 function apply(values){
  table.style.width=values.reduce((sum,w)=>sum+w,0)+'px';
  table.style.minWidth='0';
  cols.forEach((col,i)=>col.style.width=values[i]+'px');
  updateAria(values);
 }
 const updateAria=bindColumnResize(table,widths,(i,initial,dx)=>{
  const next=initial.slice();
  next[i]=Math.max(columns[i][2],initial[i]+dx);
  columns.forEach(([key],j)=>saved[key]=next[j]);
  apply(next);
 },commit);
 if(columns.every(([key,,min])=>saved[key]>=min))apply(columns.map(([key])=>saved[key]));
 else updateAria(widths());
}

// 两种列表共用输入。始终相对按下时的宽度计算，具体分配规则由各自的表格决定。
export function bindColumnResize(table,widths,shift,commit){
 const grips=table.querySelectorAll('.col-grip');
 grips.forEach((grip,i)=>{
  grip.onpointerdown=e=>{
   if(e.button!==0)return;
   e.preventDefault();
   const initial=widths(),origin=e.clientX;
   grip.setPointerCapture(e.pointerId);
   grip.classList.add('moving');
   grip.onpointermove=move=>shift(i,initial,move.clientX-origin);
   grip.onlostpointercapture=()=>{
    grip.onpointermove=null;
    grip.classList.remove('moving');
    // 拖动只更新预览，松手再写入偏好，避免每一帧都访问本地存储。
    commit?.();
   };
  };
  grip.onkeydown=e=>{
   if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
   e.preventDefault();
   shift(i,widths(),e.key==='ArrowRight'?8:-8);
   commit?.();
  };
 });
 return values=>grips.forEach((grip,i)=>grip.setAttribute('aria-valuenow',Math.round(values[i])));
}
