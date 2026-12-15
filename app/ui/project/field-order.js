// 拖动过程中只移动视觉位置，保留原节点的指针捕获、勾选和弹窗草稿。
export function bindFieldDrag(body,move){
 body.onpointerdown=e=>{
  const grip=e.target.closest('.field-grip');
  if(!grip||e.button!==0)return;
  e.preventDefault();
  const rows=[...body.querySelectorAll('[data-i]')];
  const source=grip.closest('[data-i]'),from=+source.dataset.i;
  const height=source.getBoundingClientRect().height,scroll=body.scrollTop;
  const top=body.querySelector('.field-head').getBoundingClientRect().bottom;
  const bottom=body.getBoundingClientRect().bottom;
  let to=from,frame,y=e.clientY;
  grip.setPointerCapture(e.pointerId);
  source.classList.add('drag-source');

  function locate(){
   // 各行等高。以原始位置为基准，避免把让位动画的中间坐标算进下一帧。
   const dy=Math.max(-from*height,Math.min(y-e.clientY+body.scrollTop-scroll,(rows.length-1-from)*height));
   source.style.transform='translateY('+dy+'px)';
   const next=from+Math.round(dy/height);
   if(next===to)return;
   to=next;
   rows.forEach((row,i)=>{
    if(i===from)return;
    const offset=i>=to&&i<from?height:i<=to&&i>from?-height:0;
    row.style.transform=offset?'translateY('+offset+'px)':'';
   });
  }
  function track(){
   const old=body.scrollTop;
   if(y<top+24)body.scrollTop-=8;
   else if(y>bottom-24)body.scrollTop+=8;
   locate();
   if(body.scrollTop!==old)frame=requestAnimationFrame(track);
  }
  function stop(){
   cancelAnimationFrame(frame);
   grip.onpointermove=grip.onpointerup=grip.onlostpointercapture=null;
   body.closest('dialog').removeEventListener('keydown',cancel);
   rows.forEach(row=>row.style.transform='');
   source.classList.remove('drag-source');
   grip.releasePointerCapture(e.pointerId);
  }
  function cancel(event){
   if(event.key==='Escape'){event.preventDefault();stop();}
  }
  body.closest('dialog').addEventListener('keydown',cancel);
  grip.onpointermove=event=>{y=event.clientY;cancelAnimationFrame(frame);track();};
  grip.onlostpointercapture=stop;
  grip.onpointerup=event=>{
   y=event.clientY;locate();stop();
   if(to!==from)move(from,to);
  };
 };
}
