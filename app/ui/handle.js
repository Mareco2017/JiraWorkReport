// 细条朝向由主进程用 ?edge= 传进来（窗口整体在屏内、背景透明，靠边那一侧才是露出来的 14px）。
const bar = document.querySelector('#bar')
const edge = new URLSearchParams(location.search).get('edge') || 'right'
document.body.classList.add('edge-' + edge)
bar.dataset.edge = edge
// 让首帧先画出来，避免透明窗口显示时是空的。
requestAnimationFrame(() => document.body.classList.add('ready'))
