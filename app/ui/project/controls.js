import {types} from '../../project-fields.js';
export const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export const dateText=d=>d?d.slice(5).split('-').map(Number).join('月')+'日':'—';
export const option=(name,color)=>({name,color});
export const icon=id=>`<svg aria-hidden="true"><use href="#todo-i-${id}"/></svg>`;
// 字段管理、分组和排序菜单按类型共用同一图标。
export function typeIcon(type){
 const shapes=[
  'M5 7V5h14v2M12 5v14m-3 0h6',
  'M4 6h16M4 12h16M4 18h10',
  'M10 4 6 20M18 4l-4 16M4 9h16M3 15h16',
  'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6',
  'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2M7 12l3 3 6-6',
  'M5 5h14a2 2 0 0 1 2 2v12H3V7a2 2 0 0 1 2-2M7 3v4m10-4v4M3 10h18',
  'M10 14l4-4m-6 1-2 2a4 4 0 0 0 6 6l2-2m-4-10 2-2a4 4 0 0 1 6 6l-2 2',
  'M3 6h18v4a2 2 0 0 0 0 4v4H3v-4a2 2 0 0 0 0-4ZM15 7v2m0 3v1m0 3v1'
 ];
 return `<svg class="type-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${shapes[type]}"/></svg>`;
}
export const palette=[['灰蓝','#617086'],['青绿','#21845e'],['草绿','#437458'],['蓝色','#406eac'],['紫色','#7959a5'],['棕色','#956338'],['橙色','#b85a28'],['红色','#b94740']];
// 浅色选项保留用户选择的色点，文字加深以便在白底和浅底上读取。
export function chipStyle(color){
 const [red,green,blue]=color.slice(1).match(/../g).map(hex=>parseInt(hex,16));
 const brightness=.2126*red+.7152*green+.0722*blue;
 const weight=Math.min(84,Math.round(8400/Math.max(1,brightness)));
 return '--tint:'+color+';--ink-weight:'+weight+'%';
}
export function chip(name,color='#617086',dot=false){
 const text=esc(name);
 return `<span class="value-chip" title="${text}" style="${chipStyle(color)}">${dot?'<i></i>':''}<span>${text}</span></span>`;
}
// 下拉框挂在当前弹窗中，参考触发控件的屏幕位置，长表单滚动时同步关闭。
export function floating(anchor,cls,html){
 const box=document.createElement('div');
 box.className=cls;box.popover='auto';box.innerHTML=html;
 const dlg=anchor.closest('dialog');
 dlg.append(box);box.showPopover();
 anchor.setAttribute('aria-expanded','true');
 const rect=anchor.getBoundingClientRect();
 if(cls==='query-menu pick-menu')box.style.width=rect.width+'px';
 const above=rect.bottom+box.offsetHeight+8>innerHeight;
 box.style.left=Math.min(rect.left,innerWidth-box.offsetWidth-12)+'px';
 box.style.top=(above?Math.max(8,rect.top-box.offsetHeight-5):rect.bottom+5)+'px';
 const scroll=dlg.querySelector('.editor-body');
 const hide=()=>box.hidePopover();
 scroll.addEventListener('scroll',hide);
 window.addEventListener('resize',hide);
 box.ontoggle=e=>{
  if(e.newState==='closed'){
   scroll.removeEventListener('scroll',hide);window.removeEventListener('resize',hide);
   anchor.setAttribute('aria-expanded','false');box.remove();
  }
 };
 return box;
}
// 保留原 select 作为表单值来源，触发器和选项共用标签预览。
export function pick(select,field){
 if(select.disabled)return;
 const trigger=document.createElement('button');
 trigger.type='button';trigger.className='field-select-button';trigger.setAttribute('aria-haspopup','listbox');
 const value=i=>field?(i?chip(field.options[i-1].name,field.options[i-1].color):'<span class="placeholder">请选择</span>'):
  typeIcon(i)+'<span>'+types[i]+'</span>';
 function paint(){
  trigger.innerHTML=value(select.selectedIndex)+icon('chevron');
  trigger.setAttribute('aria-label',(field?.label||'字段类型')+' '+select.selectedOptions[0].textContent);
 }
 trigger.id=select.id+'-trigger';
 select.closest('.field').querySelector('label').htmlFor=trigger.id;
 select.hidden=true;select.after(trigger);paint();
 select.addEventListener('change',paint);
 trigger.onclick=()=>{
  const html=Array.from(select.options,(_,i)=>`<button type="button" role="option" aria-selected="${select.selectedIndex===i}" data-i="${i}">${value(i)}<span class="check-slot">${select.selectedIndex===i?icon('check'):''}</span></button>`).join('');
  const menu=floating(trigger,'query-menu pick-menu',html);menu.role='listbox';
  menu.onclick=e=>{
   const btn=e.target.closest('button');if(!btn)return;
   select.selectedIndex=+btn.dataset.i;
   menu.hidePopover();trigger.focus();select.dispatchEvent(new Event('change'));
  };
  const selected=menu.querySelector('[aria-selected=true]');
  selected.focus({preventScroll:true});
  menu.scrollTop=Math.max(0,selected.offsetTop-menu.clientHeight/2);
  menu.onkeydown=e=>{
   if(!['ArrowUp','ArrowDown'].includes(e.key))return;
   e.preventDefault();
   const active=menu.querySelector(':focus');
   const next=e.key==='ArrowDown'?active.nextElementSibling:active.previousElementSibling;
   next?.focus();
  };
 };
}
export function showPalette(button){
 const row=button.closest('.opt'),field=row.querySelector('input[type=hidden]');
 const menu=floating(button,'color-menu',`<div class="swatches">${palette.map(([name,c])=>`<button type="button" data-color="${c}" style="--tint:${c}" aria-label="${name}" title="${name}" aria-pressed="${c===field.value}">${c===field.value?icon('check'):''}</button>`).join('')}</div>
 <label class="own-color"><input type="color" aria-label="自定义颜色" value="${field.value}"><span>自定义颜色</span><output>${field.value.toUpperCase()}</output></label>`);
 const custom=menu.querySelector('input');
 function apply(color){
  field.value=color;
  button.querySelector('.value-chip').style.cssText=chipStyle(color);
  menu.querySelector('output').textContent=color.toUpperCase();
 }
 menu.querySelector('.swatches').onclick=e=>{
  const swatch=e.target.closest('button');if(!swatch)return;
  apply(swatch.dataset.color);menu.hidePopover();button.focus();
 };
 custom.oninput=()=>{apply(custom.value);menu.querySelectorAll('[data-color]').forEach(b=>b.replaceChildren());};
 custom.onchange=()=>{menu.hidePopover();button.focus();};
 (menu.querySelector('[aria-pressed=true]')||menu.querySelector('button')).focus({preventScroll:true});
}
export function opt(o,index=''){
 return `<div class="opt" data-old="${index}">
  <input type="hidden" value="${o.color}"><input type="text" aria-label="选项名称" value="${esc(o.name)}" placeholder="选项名称">
  <button type="button" class="color-trigger" aria-label="配置选项颜色" aria-haspopup="true" title="选择标签颜色">${chip(o.name||'新选项',o.color,true)}${icon('chevron')}</button>
  <button type="button" class="icon-button remove-option" aria-label="移除选项" title="移除选项">${icon('trash')}</button></div>`;
}
export function bindOptions(){
 const list=document.querySelector('#optionList');
 document.querySelector('#moreOptions').onclick=()=>{
  const color=palette[list.childElementCount%palette.length][1];
  list.insertAdjacentHTML('beforeend',opt(option('',color)));
  list.lastElementChild.querySelector('[type=text]').focus();
 };
 list.oninput=e=>{
  const tag=e.target.closest('.opt').querySelector('.value-chip');
  tag.title=tag.lastElementChild.textContent=e.target.value.trim()||'新选项';
 };
 list.onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.matches('.color-trigger'))showPalette(b);else b.closest('.opt').remove();
 };
}
