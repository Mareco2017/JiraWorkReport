/* 需求甘特图（需求池下面的独立入口「甘特图」）
   - 行：需求为行，可展开子事项；未排期、已完成分组显示
   - 条：期望窗口（可拖、可改两端）+ 实际跨度（子事项汇总，带进度）
   - 时间轴：日 / 周 / 月 三档，今天线、周末底纹，横向滚动时左列钉住
   状态都放在 planner 的 plan 上（plan.ganttZoom / plan.ganttOpen / plan.ganttRange）。 */

import {emptyState} from './empty-state.js';

const ZOOM_WIDTH = {day: 34, week: 16, month: 7};
const TASK_LABEL = {todo: '待办', doing: '进行中', done: '已完成', cancelled: '已取消'};
const DEFAULT_WINDOW = 5;

export function createGantt(deps) {
  const {plan, D, esc, attr, hours, base, commit, toast} = deps;
  const zoom = () => (ZOOM_WIDTH[plan.ganttZoom] ? plan.ganttZoom : 'day');
  const dayWidth = () => ZOOM_WIDTH[zoom()];
  const openSet = () => (Array.isArray(plan.ganttOpen) ? plan.ganttOpen : []);

  const fmtShort = ymd => {
    if (!ymd) return '';
    const [, month, day] = String(ymd).split('-');
    return `${Number(month)}/${Number(day)}`;
  };
  const iso = date => D.fmt(date);
  const shift = (ymd, days) => (ymd ? iso(D.addDays(D.parseD(ymd), days)) : ymd);
  const spanDays = (start, finish) => D.spanDays(start, finish);
  const offsetOf = (range, ymd) => D.dayDiff(range.from, ymd);
  const barStyle = (range, start, finish) => {
    if (!start) return '';
    const left = offsetOf(range, start);
    const span = spanDays(start, finish);
    return `left:calc(var(--gantt-day) * ${left});width:calc(var(--gantt-day) * ${span})`;
  };

  function daysOf(range) {
    const list = [];
    const end = D.parseD(range.to);
    for (let cursor = D.parseD(range.from); cursor <= end; cursor = D.addDays(cursor, 1)) {
      const weekday = (cursor.getDay() + 6) % 7;
      list.push({
        ymd: iso(cursor),
        label: cursor.getDate(),
        month: cursor.getMonth() + 1,
        year: cursor.getFullYear(),
        weekend: weekday >= 5,
        workday: D.isWorkday(cursor, plan.data.settings)
      });
    }
    return list;
  }

  function monthsOf(days) {
    const groups = [];
    days.forEach(day => {
      const last = groups[groups.length - 1];
      if (last && last.month === day.month && last.year === day.year) { last.span += 1; return; }
      groups.push({month: day.month, year: day.year, span: 1});
    });
    return groups;
  }

  /* ------------------------------------------------------------ 渲染 */
  function toolbarHtml() {
    const lines = (plan.data ? plan.data.settings.productLines : []) || [];
    return `<div class="plan-toolbar plan-toolbar-gantt">
  <input type="search" class="plan-search" id="demandSearch" placeholder="搜索需求标题、来源、问题…" value="${attr(plan.demandFilters.search)}" />
  <select id="demandProduct"><option value="">全部产品线</option>${lines.map(line => `<option value="${attr(line.id)}"${plan.demandFilters.product === line.id ? ' selected' : ''}>${esc(line.name)}${line.active ? '' : '（停用）'}</option>`).join('')}</select>
  <select id="demandStatus"><option value="">全部状态</option>${D.DEMAND_STATUSES.map(item => `<option value="${item.id}"${plan.demandFilters.status === item.id ? ' selected' : ''}>${item.label}</option>`).join('')}</select>
  <select id="demandPriority"><option value="">全部优先级</option>${D.DEMAND_PRIORITIES.map(item => `<option value="${item.id}"${plan.demandFilters.priority === item.id ? ' selected' : ''}>${item.label}</option>`).join('')}</select>
  <div class="plan-seg" role="group" aria-label="时间粒度">
    ${[['day', '日'], ['week', '周'], ['month', '月']].map(([id, label]) => `<button type="button" data-act="gantt-zoom" data-zoom="${id}" class="${zoom() === id ? 'active' : ''}">${label}</button>`).join('')}
  </div>
  <button type="button" class="plan-btn" data-act="gantt-today">今天</button>
  <button type="button" class="plan-btn" data-act="gantt-expand-all">${openSet().length ? '全部收起' : '全部展开'}</button>
</div>`;
  }

  function hintHtml(demand) {
    return `<span class="gantt-hint" data-gantt-create="${attr(demand.id)}">拖我圈一个期望区间</span>`;
  }

  function demandRowHtml(range, row) {
    const {demand, schedule} = row;
    const open = openSet().includes(demand.id);
    const done = demand.status === 'done';
    const today = iso(base());
    const late = Boolean(schedule.finish) && schedule.finish < today && !done;
    const percent = schedule.total ? Math.round((schedule.done / schedule.total) * 100) : 0;
    const hasWindow = Boolean(schedule.windowStart && schedule.windowFinish);
    const windowBar = hasWindow
      ? `<span class="gantt-window${done ? ' is-done' : ''}${spanDays(schedule.windowStart, schedule.windowFinish) * dayWidth() < 96 ? ' is-narrow' : ''}" data-gantt-window="${attr(demand.id)}" style="${barStyle(range, schedule.windowStart, schedule.windowFinish)}" title="期望窗口 ${esc(schedule.windowStart)} → ${esc(schedule.windowFinish)}（拖两端改长度）">
    <i class="gantt-edge gantt-edge-l" data-edge="l"></i>
    <span class="gantt-window-text">${esc(fmtShort(schedule.windowStart))} → ${esc(fmtShort(schedule.windowFinish))}</span>
    <i class="gantt-edge gantt-edge-r" data-edge="r"></i>
  </span>`
      : '';
    const actualBar = schedule.start
      ? `<span class="gantt-actual${done ? ' is-done' : ''}${late ? ' is-late' : ''}" style="${barStyle(range, schedule.start, schedule.finish)}" title="子事项排期 ${esc(schedule.start)} → ${esc(schedule.finish)} · ${schedule.done}/${schedule.total} 项完成">
    <i class="gantt-fill" style="width:${percent}%"></i>
  </span>`
      : '';
    const meta = [
      D.demandStatusLabel(demand.status),
      D.productName(plan.data, demand.productLineId),
      schedule.total ? `${schedule.done}/${schedule.total} 项 · ${hours(schedule.hours)}h` : '未拆解',
      schedule.overWindow.length ? `${schedule.overWindow.length} 项超窗口` : ''
    ].filter(Boolean).join(' · ');
    return `<div class="gantt-row gantt-demand${done ? ' is-done' : ''}${hasWindow ? ' has-window' : ''}${schedule.start ? ' has-actual' : ''}" data-demand="${attr(demand.id)}">
  <div class="gantt-left">
    ${schedule.total ? `<button type="button" class="gantt-toggle" data-act="gantt-expand" data-demand="${attr(demand.id)}" aria-expanded="${open ? 'true' : 'false'}" aria-label="${open ? '收起子事项' : '展开子事项'}">${open ? '▾' : '▸'}</button>` : '<span class="gantt-toggle gantt-toggle-empty" aria-hidden="true"></span>'}
    <span class="plan-pill ${D.demandPriorityClass(demand.priority)}">${D.demandPriorityLabel(demand.priority)}</span>
    <span class="gantt-titles">
      <span class="gantt-title">${esc(demand.title)}</span>
      <span class="gantt-meta">${esc(meta)}</span>
    </span>
  </div>
  <div class="gantt-track" data-gantt-track="${attr(demand.id)}">${windowBar}${actualBar}${hasWindow ? '' : hintHtml(demand)}</div>
</div>`;
  }

  function taskRowHtml(range, demand, task, schedule) {
    const today = iso(base());
    const late = Boolean(task.plannedFinish) && task.plannedFinish < today && task.status !== 'done' && task.status !== 'cancelled';
    const over = schedule.overWindow.includes(task.id);
    const label = [TASK_LABEL[task.status] || '', `${hours(task.estimatedHours)}h`, task.locked ? '已锁定' : '', over ? '超期望窗口' : ''].filter(Boolean).join(' · ');
    return `<div class="gantt-row gantt-sub${over ? ' is-over' : ''}" data-task="${attr(task.id)}" data-demand="${attr(demand.id)}">
  <div class="gantt-left gantt-left-sub">
    <span class="gantt-dot is-${attr(task.status)}" aria-hidden="true"></span>
    <span class="gantt-titles">
      <span class="gantt-title">${esc(task.title)}</span>
      <span class="gantt-meta">${esc(label)}</span>
    </span>
  </div>
  <div class="gantt-track" data-gantt-track-task="${attr(task.id)}">
    <span class="gantt-taskbar is-${attr(task.status)}${late ? ' is-late' : ''}${task.locked ? ' is-locked' : ''}" data-gantt-task="${attr(task.id)}" style="${barStyle(range, task.plannedStart, task.plannedFinish)}" title="${esc(task.title)} · ${esc(task.plannedStart || '未排期')} → ${esc(task.plannedFinish || '')}">
      <i class="gantt-edge gantt-edge-l" data-edge="l"></i>
      <i class="gantt-edge gantt-edge-r" data-edge="r"></i>
    </span>
  </div>
</div>`;
  }

  function dividerHtml(label, count) {
    return `<div class="gantt-row gantt-divider"><div class="gantt-left"><span class="gantt-divider-label">${esc(label)} <em>${count}</em></span></div><div class="gantt-track"></div></div>`;
  }

  function viewHtml() {
    const current = plan.host ? plan.host.querySelector('.gantt-scroll') : null;
    const keepLeft = current ? current.scrollLeft : null;
    const rows = D.ganttRows(plan.data, plan.demandFilters);
    if (!rows.length) {
      plan.ganttRange = null;
      const filters = plan.demandFilters || {};
    const filtered = Boolean(filters.search || filters.product || filters.status || filters.priority);
    if (filtered) {
      return emptyState({
        icon: 'gantt',
        title: '当前筛选下没有需求',
        hint: '放宽筛选条件，或回「需求池」补几条需求再来排期。',
        action: '<button type="button" class="primary plan-btn" data-act="gantt-reset-filters">清空筛选</button>',
        fill: true
      });
    }
    return emptyState({
      icon: 'gantt',
      title: '还没有需求可以排期',
      hint: '先在「需求池」里记下需求，再到时间轴上按住拖动，圈出期望窗口。',
      action: '<button type="button" class="primary plan-btn" data-act="new-demand">＋ 新增需求</button>',
      fill: true
    });
    }
    const range = D.ganttRange(rows, base());
    plan.ganttRange = range;
    plan.ganttScrollLeft = keepLeft;
    const days = daysOf(range);
    const months = monthsOf(days);
    const today = iso(base());
    const todayOffset = offsetOf(range, today);
    const counts = {
      scheduled: rows.filter(row => row.bucket === 0 || row.bucket === 1).length,
      unscheduled: rows.filter(row => row.bucket === 2).length,
      done: rows.filter(row => row.bucket === 3).length
    };
    const body = [];
    let lastBucket = null;
    rows.forEach(row => {
      if (row.bucket !== lastBucket) {
        if (row.bucket === 2) body.push(dividerHtml('未排期', counts.unscheduled));
        if (row.bucket === 3) body.push(dividerHtml('已完成', counts.done));
        lastBucket = row.bucket;
      }
      body.push(demandRowHtml(range, row));
      if (openSet().includes(row.demand.id)) {
        row.schedule.tasks.forEach(task => body.push(taskRowHtml(range, row.demand, task, row.schedule)));
      }
    });
    return `<div class="gantt is-${zoom()}" style="--gantt-day:${dayWidth()}px;--gantt-days:${days.length}" data-range-from="${attr(range.from)}" data-range-to="${attr(range.to)}">
  <div class="gantt-scroll">
    <div class="gantt-canvas">
      <div class="gantt-head">
        <div class="gantt-head-left"><span>需求 / 事项</span><span class="gantt-head-count">${rows.length} 条 · 已排 ${counts.scheduled}</span></div>
        <div class="gantt-head-time">
          <div class="gantt-months">${months.map(item => `<span class="gantt-month" style="width:calc(var(--gantt-day) * ${item.span})"><i class="gantt-month-label">${item.year}年${item.month}月</i></span>`).join('')}</div>
          <div class="gantt-days">${days.map(day => `<span class="gantt-day${day.weekend ? ' is-weekend' : ''}${day.workday ? '' : ' is-rest'}${day.ymd === today ? ' is-today' : ''}" style="width:var(--gantt-day)">${day.label}</span>`).join('')}</div>
        </div>
      </div>
      <div class="gantt-body">
        ${body.join('\n')}
        <i class="gantt-now" style="left:calc(var(--gantt-left) + var(--gantt-day) * ${todayOffset})" aria-hidden="true"></i>
      </div>
    </div>
  </div>
</div>`;
  }

  /** 渲染后：恢复横向位置（第一次进来看今天附近）。 */
  function afterRender(host) {
    const scroll = host.querySelector('.gantt-scroll');
    if (!scroll) return;
    const width = dayWidth();
    const scrollable = scroll.scrollWidth > scroll.clientWidth + 1;
    if (plan.ganttScrollLeft != null && scrollable) {
      scroll.scrollLeft = plan.ganttScrollLeft;
      // 内容还没排好时赋值得不到真实位置，别把 0 记成用户意图
      if (scroll.scrollLeft === 0 && plan.ganttScrollLeft > 0) plan.ganttScrollLeft = null;
      return;
    }
    const range = plan.ganttRange;
    const offset = range ? offsetOf(range, iso(base())) : 0;
    const target = Math.max(0, offset * width - 140);
    scroll.scrollLeft = target;
    plan.ganttScrollLeft = scroll.scrollLeft > 0 ? scroll.scrollLeft : null;
  }

  function scrollToToday() {
    const scroll = plan.host ? plan.host.querySelector('.gantt-scroll') : null;
    let range = plan.ganttRange;
    if (!scroll) return;
    if (!range) {
      const rows = D.ganttRows(plan.data, plan.demandFilters);
      if (!rows.length) return;
      range = D.ganttRange(rows, base());
    }
    const offset = offsetOf(range, iso(base()));
    // 不用平滑滚动：窗口被遮挡/最小化时 rAF 会被节流，scrollTo 可能压根不动
    const target = Math.max(0, offset * dayWidth() - 140);
    scroll.scrollLeft = target;
    plan.ganttScrollLeft = scroll.scrollLeft;
  }

  /* ------------------------------------------------------------ 交互：展开 / 缩放 / 今天 */
  function action(name, target) {
    if (name === 'gantt-zoom') {
      const next = target.dataset.zoom;
      if (!ZOOM_WIDTH[next] || next === zoom()) return true;
      plan.ganttZoom = next;
      if (plan.data) plan.data.settings.ganttZoom = next;
      plan.ganttScrollLeft = null;
      deps.save();
      deps.render();
      return true;
    }
    if (name === 'gantt-today') {
      scrollToToday();
      return true;
    }
    if (name === 'gantt-expand') {
      toggle(target.dataset.demand);
      return true;
    }
    if (name === 'gantt-expand-all') {
      const rows = D.ganttRows(plan.data, plan.demandFilters);
      const withTasks = rows.filter(row => row.schedule.total).map(row => row.demand.id);
      plan.ganttOpen = openSet().length ? [] : withTasks;
      deps.render();
      return true;
    }
    return false;
  }

  function toggle(demandId) {
    if (!demandId) return;
    const set = openSet().slice();
    const index = set.indexOf(demandId);
    if (index >= 0) set.splice(index, 1);
    else set.push(demandId);
    plan.ganttOpen = set;
    deps.render();
  }

  /* ------------------------------------------------------------ 拖拽 */
  let drag = null;
  let bound = false;

  function attach(container) {
    if (!bound) {
      bound = true;
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onUp);
    }
    if (container.__ganttWired) return;
    container.__ganttWired = true;
    container.addEventListener('pointerdown', onDown);
    container.addEventListener('click', onRowClick);
    // 记住用户滚到的位置，重画时回到这里（capture：scroll 不冒泡）
    container.addEventListener('scroll', event => {
      if (plan.view !== 'gantt') return;
      const node = event.target;
      if (node && node.classList && node.classList.contains('gantt-scroll')) plan.ganttScrollLeft = node.scrollLeft;
    }, true);
  }

  function onRowClick(event) {
    if (!plan.host || plan.view !== 'gantt') return;
    if (Date.now() - (plan.ganttSuppressClick || 0) < 250) return;
    const row = event.target.closest('.gantt-row');
    if (!row || event.target.closest('[data-act]')) return;
    const taskBar = event.target.closest('[data-gantt-task]');
    if (taskBar) {
      plan.selectedId = taskBar.dataset.ganttTask;
      plan.editing = false;
      plan.demandId = '';
      plan.demandDraft = null;
      deps.render();
      return;
    }
    // 条上点开对应详情；左列空白也能点
    const onBar = event.target.closest('[data-gantt-window], .gantt-actual');
    if (!row.dataset.task && !onBar && event.target.closest('.gantt-track')) return;
    if (row.dataset.task) {
      plan.selectedId = row.dataset.task;
      plan.editing = false;
      plan.demandId = '';
      plan.demandDraft = null;
      deps.render();
      return;
    }
    if (row.dataset.demand) {
      plan.demandId = row.dataset.demand;
      plan.selectedId = '';
      plan.demandEditing = false;
      plan.demandDraft = null;
      deps.render();
    }
  }

  function dayIndexAt(track, clientX) {
    const rect = track.getBoundingClientRect();
    return Math.max(0, Math.floor((clientX - rect.left) / dayWidth()));
  }

  function onDown(event) {
    if (!plan.host || plan.view !== 'gantt' || event.button !== 0) return;
    if (!event.target.closest('.gantt')) return;
    const range = plan.ganttRange;
    if (!range) return;
    const windowBar = event.target.closest('[data-gantt-window]');
    const taskBar = event.target.closest('[data-gantt-task]');
    const track = event.target.closest('.gantt-track');
    if (!track) return;
    let mode = 'move';
    let element = windowBar || taskBar;
    if (!element) {
      // 空轨道按下：给这个需求新建一个期望窗口
      const demandId = track.dataset.ganttTrack;
      const demand = demandId ? plan.data.demands.find(item => item.id === demandId) : null;
      if (!demand || demand.status === 'done') return;
      const startIndex = dayIndexAt(track, event.clientX);
      element = document.createElement('span');
      element.className = 'gantt-window is-ghost';
      element.dataset.ganttWindow = demand.id;
      track.append(element);
      drag = {kind: 'window', demandId: demand.id, element, track, mode: 'create', isNew: true, x: event.clientX, anchor: startIndex, startIndex, finishIndex: startIndex + DEFAULT_WINDOW - 1, moved: false};
      paint();
      event.preventDefault();
      return;
    }
    if (event.target.closest('.gantt-edge')) mode = event.target.closest('.gantt-edge').dataset.edge === 'l' ? 'resize-l' : 'resize-r';
    else {
      // 没精确点到手柄也算：只要落点离条的两端够近就当拉伸，不然「拖完想改长度」会整条被拖走
      const rect = element.getBoundingClientRect();
      const near = Math.max(8, Math.min(14, rect.width / 3));
      if (rect.width > near * 2) {
        if (Math.abs(event.clientX - rect.left) <= near) mode = 'resize-l';
        else if (Math.abs(event.clientX - rect.right) <= near) mode = 'resize-r';
      }
    }
    if (taskBar) {
      const task = plan.data.tasks.find(item => item.id === taskBar.dataset.ganttTask);
      if (!task || task.status === 'done' || task.status === 'cancelled') return;
      const startIndex = offsetOf(range, task.plannedStart);
      const finishIndex = offsetOf(range, task.plannedFinish || task.plannedStart);
      drag = {kind: 'task', taskId: task.id, element, track, mode, isNew: false, x: event.clientX, originStart: startIndex, originFinish: finishIndex, startIndex, finishIndex, moved: false};
    } else {
      const demand = plan.data.demands.find(item => item.id === element.dataset.ganttWindow);
      if (!demand) return;
      const startIndex = offsetOf(range, demand.plannedStart);
      const finishIndex = offsetOf(range, demand.plannedFinish || demand.plannedStart);
      drag = {kind: 'window', demandId: demand.id, element, track, mode, isNew: false, x: event.clientX, originStart: startIndex, originFinish: finishIndex, startIndex, finishIndex, moved: false};
    }
    paint();
    event.preventDefault();
  }

  function onMove(event) {
    if (!drag) return;
    if (!plan.ganttRange) return;
    drag.moved = true;
    const dayW = dayWidth();
    if (drag.mode === 'move') {
      const delta = Math.round((event.clientX - drag.x) / dayW);
      drag.startIndex = drag.originStart + delta;
      drag.finishIndex = drag.originFinish + delta;
      if (drag.startIndex < 0) {
        drag.finishIndex += -drag.startIndex;
        drag.startIndex = 0;
      }
    } else if (drag.mode === 'create') {
      const index = dayIndexAt(drag.track, event.clientX);
      drag.startIndex = Math.max(0, Math.min(drag.anchor, index));
      drag.finishIndex = Math.max(drag.anchor, index);
    } else {
      const index = Math.max(0, dayIndexAt(drag.track, event.clientX));
      if (drag.mode === 'resize-l') drag.startIndex = Math.min(index, drag.finishIndex);
      else drag.finishIndex = Math.max(index, drag.startIndex);
    }
    paint();
  }

  function paint() {
    if (!drag) return;
    const start = Math.max(0, drag.startIndex);
    const finish = Math.max(start, drag.finishIndex);
    drag.startIndex = start;
    drag.finishIndex = finish;
    drag.element.style.left = `calc(var(--gantt-day) * ${start})`;
    drag.element.style.width = `calc(var(--gantt-day) * ${finish - start + 1})`;
    drag.element.dataset.dragging = 'true';
    if (drag.kind === 'window') {
      const text = drag.element.querySelector('.gantt-window-text');
      if (text) text.textContent = `${fmtShort(ymdOf(start))} → ${fmtShort(ymdOf(finish))}`;
    }
    // 拖动过程中实时显示日期气泡
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'gantt-tip';
      document.body.append(tip);
    }
    tip.textContent = `${ymdOf(start)} → ${ymdOf(finish)} · ${finish - start + 1} 天`;
    tip.style.display = 'block';
    const box = drag.element.getBoundingClientRect();
    tip.style.left = `${Math.round(box.left)}px`;
    tip.style.top = `${Math.round(box.top - 26)}px`;
  }

  let tip = null;
  function dropTip() {
    if (tip) tip.style.display = 'none';
  }

  function ymdOf(index) {
    const range = plan.ganttRange;
    return range ? iso(D.addDays(D.parseD(range.from), index)) : '';
  }

  function onUp(event) {
    dropTip();
    if (!drag) return;
    const current = drag;
    drag = null;
    const range = plan.ganttRange;
    if (!range || !current.moved) {
      if (current.isNew && current.element && current.element.parentNode) current.element.remove();
      return;
    }
    plan.ganttSuppressClick = Date.now();
    const start = Math.max(0, current.startIndex);
    const finish = Math.max(start, current.finishIndex);
    const startYmd = ymdOf(start);
    const finishYmd = ymdOf(finish);
    if (!startYmd) return;
    if (current.kind === 'window') {
      const demand = plan.data.demands.find(item => item.id === current.demandId);
      if (!demand) return;
      demand.plannedStart = startYmd;
      demand.plannedFinish = finishYmd;
      demand.updatedAt = new Date().toISOString();
      commit({reschedule: false});
      toast(`期望窗口：${fmtShort(startYmd)} → ${fmtShort(finishYmd)}`);
      return;
    }
    const task = plan.data.tasks.find(item => item.id === current.taskId);
    if (!task) return;
    const total = task.status === 'doing' ? (Number(task.remainingHours) || Number(task.estimatedHours) || 0) : (Number(task.estimatedHours) || 0);
    task.locked = true;
    task.lockedSlots = D.distributeSlots(startYmd, finishYmd, total, date => D.isWorkday(date, plan.data.settings));
    task.plannedStart = startYmd;
    task.plannedFinish = finishYmd;
    task.updatedAt = new Date().toISOString();
    commit();
    toast(`已锁定排期：${String(task.title).slice(0, 12)} ${fmtShort(startYmd)} → ${fmtShort(finishYmd)}`);
  }

  return {toolbarHtml, viewHtml, afterRender, scrollToToday, action, attach, toggle};
}
