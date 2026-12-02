/* 个人事项 + 产品需求池（移植自「序事」v9）。
   与 JIRA 完全解耦：数据走 plannerLoad / plannerSave / plannerImport / plannerExport。
   视觉用浅绿主色（--mint #0A8F83），与工时填报的蓝色区分开。 */
import * as D from './planner-data.js';
import {createGantt} from './planner-gantt.js'
import {emptyState} from './empty-state.js';

const VIEW_COPY = {
  all: ['个人工作事项', '记录待办事项，跟进需求进度，提升工作效率'],
  today: ['今天', '聚焦今天要完成的事项'],
  completed: ['已完成', '回顾已经完成的工作成果'],
  doing: ['进行中', '持续跟进正在推进的事项'],
  todo: ['待处理', '安排还未开始的工作'],
  overdue: ['逾期', '优先处理已经超过交付日期的事项'],
  calendar: ['工作日历', '按排期日期查看事项分布'],
  demands: ['需求池', '收集产品机会，评估价值，再把需求拆解成可排期事项'],
  gantt: ['需求甘特图', '按需求看期望窗口与实际排期，条的两端都能拖']
};
const PRIORITY_CLASS = {高: 'p-high', 中: 'p-mid', 低: 'p-low'};
const TASK_STATE = {todo: '待办', doing: '进行中', done: '已完成'};
const SAVE_DELAY = 400;

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]));
const attr = value => esc(value);
const hours = value => String(Math.round(Number(value || 0) * 100) / 100);
const shortDay = value => (value ? String(value).slice(5).replace('-', '/') : '—');
const uid = prefix => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export function createPlanner({call, toast, prefillDaily, navigate}) {
  const plan = {
    data: null,
    host: null,
    view: 'all',
    selectedId: '',
    editing: false,
    demandId: '',
    linker: null,
    composerOpen: false,
    rtTarget: null,
    demandDraft: null,
    demandEditing: false,
    // 期望窗口默认按只读文本显示，点「设置窗口」才浮出两个日期框（详情页不该像个表单）
    windowEditing: false,
    dragId: '',
    dropHint: null,
    composer: {title: '', quadrant: 'q2', hours: '1', due: '', project: ''},
    filters: {search: '', project: '', from: '', to: ''},
    demandFilters: {search: '', product: '', status: '', priority: '', sort: 'manual'},
    calendarCursor: new Date(),
    ganttZoom: 'day',
    ganttOpen: [],
    ganttRange: null,
    ganttScrollLeft: null,
    ganttSuppressClick: 0,
    onScreen: false,
    loading: null,
    timer: null,
    saving: null,
    noticeShown: false
  };

  const base = () => {
    const text = new Date().toLocaleDateString('sv-SE');
    return D.parseD(text);
  };
  const todayYmd = () => D.fmt(base());

  /** 甘特图模块（懒创建，依赖上面的 plan 与 commit/render）。 */
  let ganttInstance = null;
  const gantt = () => (ganttInstance || (ganttInstance = createGantt({plan, D, esc, attr, hours, base, commit, toast, save, render})));

  /* ---------------------------------------------------------------- 数据 */
  function apply(loaded) {
    if (!loaded || !loaded.data) return false;
    plan.data = loaded.data;
    D.reschedule(plan.data, base());
    plan.ganttZoom = plan.data.settings.ganttZoom || 'day';
    if (loaded.notice && !plan.noticeShown) { plan.noticeShown = true; toast(loaded.notice); }
    else if (loaded.damaged) toast(loaded.notice || '事项数据读取失败');
    return true;
  }

  function adopt(loaded) {
    if (plan.data) return;
    apply(loaded);
  }

  /** 启动时取一次事项数据（initialize 不带它，避免每次刷新都传 1.5 MB）。 */
  async function preload() {
    if (plan.data || plan.loading) return plan.loading;
    plan.loading = call('plannerLoad')
      .then(loaded => {
        apply(loaded);
        renderSidebarNav();
        if (plan.onScreen && plan.host) render();
      })
      .catch(error => { toast('事项数据读取失败：' + error.message); })
      .finally(() => { plan.loading = null; });
    return plan.loading;
  }

  function saveNow() {
    if (!plan.data) return Promise.resolve();
    plan.timer = null;
    plan.saving = call('plannerSave', {data: plan.data})
      .catch(error => { toast('事项保存失败：' + error.message); })
      .finally(() => { plan.saving = null; });
    return plan.saving;
  }

  function save() {
    if (plan.timer) clearTimeout(plan.timer);
    plan.timer = setTimeout(saveNow, SAVE_DELAY);
  }

  async function flush() {
    if (plan.timer) { clearTimeout(plan.timer); await saveNow(); }
    if (plan.saving) await plan.saving;
  }

  // 窗口被隐藏 / 最小化后 Chrome 会节流定时器，防抖保存可能拖到几十秒；隐藏时立刻落盘。
  // （不挂 pagehide：页面重载时它会把渲染层内存里的旧数据写回，反而覆盖刚从磁盘读进来的状态。）
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

  function commit({reschedule = true} = {}) {
    if (!plan.data) return;
    if (reschedule) D.reschedule(plan.data, base());
    save();
    render();
  }

  /* ---------------------------------------------------------------- 计数与侧栏 */
  function navCounts() {
    if (!plan.data) return null;
    return D.counts(plan.data, base());
  }

  function renderSidebarNav() {
    // 侧栏只负责高亮当前视图：不显示数字，也不铺分类（分类筛选在工具栏里）。
    document.querySelectorAll('[data-plan-view]').forEach(node => {
      const active = node.dataset.planView === plan.view && plan.onScreen;
      node.classList.toggle('active', active);
    });
  }

  const isPageOpen = () => plan.onScreen;

  /* ---------------------------------------------------------------- 渲染：外壳 */
  function copy() { return VIEW_COPY[plan.view] || VIEW_COPY.all; }

  function shell() {
    const [title, subtitle] = copy();
    const isDemand = plan.view === 'demands';
    const isGantt = plan.view === 'gantt';
    const isCalendar = plan.view === 'calendar';
    return `<header class="topbar plan-topbar">
  <div class="top-title"><h1>${esc(title)}</h1><span class="plan-sub">${esc(subtitle)}</span></div>
  ${isCalendar ? '' : `<div class="plan-top-actions">
    ${isDemand || isGantt
      ? '<button type="button" class="primary plan-btn" data-act="new-demand">＋ 新增需求</button>'
      : plan.composerOpen ? '' : '<button type="button" class="primary plan-btn" data-act="focus-composer">＋ 新建事项</button>'}
    <button type="button" class="plan-btn" data-act="import">导入</button>
    <button type="button" class="plan-btn" data-act="export">导出</button>
    <button type="button" class="plan-btn" data-act="settings">设置</button>
  </div>`}
</header>
<div class="plan-layout${isDemand ? ' is-demand' : ''}${isGantt ? ' is-gantt' : ''}${isCalendar ? ' is-calendar' : ''}">
  <section class="plan-main">
    ${isCalendar || isDemand || isGantt || !plan.composerOpen ? '' : composerHtml()}
    ${isCalendar || isDemand || isGantt ? '' : workloadHtml()}
    ${toolbarHtml()}
    <div class="plan-body" id="planBody"></div>
  </section>
  <div class="plan-scrim" data-act="close-detail" aria-hidden="true"></div>
  <aside class="plan-side" id="planSide" aria-label="详情">
    <div class="plan-side-bar"><button type="button" class="plan-side-close" data-act="close-detail" aria-label="关闭详情" title="关闭（Esc）">×</button></div>
    <div class="plan-side-body" id="planSideBody"></div>
  </aside>
</div>
<input type="file" id="planImportFile" accept="application/json,.json" hidden />`;
  }

  function composerHtml() {
    const value = plan.composer;
    return `<form class="plan-composer" id="planComposer" autocomplete="off">
  <textarea id="planTitle" rows="2" placeholder="输入一个事项，支持换行；Ctrl+Enter 或点「添加」保存">${esc(value.title)}</textarea>
  <div class="plan-composer-row">
    <label class="plan-field"><span>重要 / 紧急</span>
      <select id="planQuadrant">
        ${Object.entries(D.QUADRANT_LABELS).map(([key, label]) => `<option value="${key}"${value.quadrant === key ? ' selected' : ''}>${label}</option>`).join('')}
      </select>
    </label>
    <label class="plan-field short"><span>工时(h)</span><input id="planHours" type="number" min="0.5" step="0.5" value="${attr(value.hours)}" /></label>
    <label class="plan-field"><span>交付日期</span><input id="planDue" type="date" value="${attr(value.due)}" /></label>
    <label class="plan-field"><span>项目 / 分类</span><input id="planProject" list="planProjectList" placeholder="未分类" value="${attr(value.project)}" /></label>
    <button type="submit" class="primary plan-btn" id="planAdd">添加</button>
    <button type="button" class="plan-btn plan-composer-close" data-act="composer-close" title="收起（Esc）">收起</button>
  </div>
  <datalist id="planProjectList">${D.projectsOf(plan.data ? plan.data.tasks : []).map(project => `<option value="${attr(project)}"></option>`).join('')}</datalist>
</form>`;
  }

  function workloadHtml() {
    const load = plan.data ? D.workloadOf(plan.data, base()) : {planned: 0, capacity: 8, over: false};
    const percent = Math.min(100, Math.round((load.planned / load.capacity) * 100));
    return `<div class="plan-workload${load.over ? ' over' : ''}">
  <strong>工作量（今日）</strong>
  <span class="plan-workload-text">已安排 ${hours(load.planned)}h / ${hours(load.capacity)}h${load.over ? ' <em class="plan-tag warn">超限</em>' : ''}</span>
  <span class="plan-track"><i style="width:${percent}%"></i></span>
</div>`;
  }

  function toolbarHtml() {
    if (plan.view === 'gantt') return gantt().toolbarHtml();
    if (plan.view === 'demands') {
      const lines = (plan.data ? plan.data.settings.productLines : []) || [];
      return `<div class="plan-toolbar">
  <input type="search" class="plan-search" id="demandSearch" placeholder="搜索需求标题、来源、问题、验收标准…" value="${attr(plan.demandFilters.search)}" />
  <select id="demandProduct"><option value="">全部产品线</option>${lines.map(line => `<option value="${attr(line.id)}"${plan.demandFilters.product === line.id ? ' selected' : ''}>${esc(line.name)}${line.active ? '' : '（停用）'}</option>`).join('')}</select>
  <select id="demandStatus"><option value="">全部状态</option>${D.DEMAND_STATUSES.map(item => `<option value="${item.id}"${plan.demandFilters.status === item.id ? ' selected' : ''}>${item.label}</option>`).join('')}</select>
  <select id="demandPriority"><option value="">全部优先级</option>${D.DEMAND_PRIORITIES.map(item => `<option value="${item.id}"${plan.demandFilters.priority === item.id ? ' selected' : ''}>${item.label}</option>`).join('')}</select>
  <select id="demandSort"><option value="manual"${plan.demandFilters.sort === 'manual' ? ' selected' : ''}>手动顺序</option><option value="priority"${plan.demandFilters.sort === 'priority' ? ' selected' : ''}>按优先级</option><option value="updated"${plan.demandFilters.sort === 'updated' ? ' selected' : ''}>最近更新</option></select>
  <div class="plan-view-switch" role="group" aria-label="视图切换">
    <button type="button" class="${plan.demandView !== 'board' ? 'active' : ''}" data-act="demand-view" data-view="list">列表</button>
    <button type="button" class="${plan.demandView === 'board' ? 'active' : ''}" data-act="demand-view" data-view="board">看板</button>
  </div>
</div>`;
    }
    const projects = D.projectsOf(plan.data ? plan.data.tasks : []);
    const sort = plan.data ? plan.data.settings.sortView : 'score';
    return `<div class="plan-toolbar">
  <div class="plan-seg" role="group" aria-label="排序方式">
    <button type="button" data-act="sort" data-sort="score" class="${sort === 'score' ? 'active' : ''}">默认排序</button>
    <button type="button" data-act="sort" data-sort="due" class="${sort === 'due' ? 'active' : ''}">最近截止</button>
    <button type="button" data-act="sort" data-sort="created" class="${sort === 'created' ? 'active' : ''}">最近创建</button>
  </div>
  <input type="search" class="plan-search" id="planSearch" placeholder="搜索标题或说明" value="${attr(plan.filters.search)}" />
  <select id="planProjectFilter"><option value="">全部分类</option>${projects.map(project => `<option value="${attr(project)}"${plan.filters.project === project ? ' selected' : ''}>${esc(project)}</option>`).join('')}</select>
  <label class="plan-range"><span>开始</span><input type="date" id="planFrom" value="${attr(plan.filters.from)}" /></label>
  <span class="plan-range-sep">至</span>
  <label class="plan-range"><span>结束</span><input type="date" id="planTo" value="${attr(plan.filters.to)}" /></label>
  ${plan.filters.search || plan.filters.project || plan.filters.from || plan.filters.to ? '<button type="button" class="plan-link" data-act="clear-filters">清空筛选</button>' : ''}
</div>`;
  }

  /* ---------------------------------------------------------------- 渲染：列表 */
  function taskCard(task) {
    const proximity = D.dueProximity(task, base());
    const tags = [
      task.status === 'done' ? '<span class="plan-pill done">已完成</span>' : task.status === 'cancelled' ? '<span class="plan-pill warn">已取消</span>' : '',
      `<span class="plan-pill ${PRIORITY_CLASS[task.priority] || 'p-mid'}">${esc(task.priority)}</span>`,
      proximity.tier === 'overdue' ? `<span class="plan-pill warn">逾期</span>` : proximity.tier === 'todaydue' ? `<span class="plan-pill warn">今天到期</span>` : '',
      task.delay > 0 ? `<span class="plan-pill warn">预计延期 ${task.delay} 天</span>` : '',
      task.locked ? `<span class="plan-pill lock">锁定</span>` : '',
      task.demandId && plan.data.demands.some(demand => demand.id === task.demandId) ? `<span class="plan-pill link">需求</span>` : ''
    ].filter(Boolean).join('');
    const note = D.cleanText(task.note);
    return `<article class="plan-card q-${D.quadrantOf(task)}${plan.selectedId === task.id ? ' sel' : ''}${task.locked ? ' locked' : ''}" data-task="${attr(task.id)}" draggable="true" tabindex="0">
  <div class="plan-card-top">
    <span class="plan-grip" aria-hidden="true">⋮⋮</span>
    <span class="plan-card-title${task.status === 'done' ? ' done' : ''}">${esc(task.title)}</span>
    <span class="plan-card-tags">${tags}</span>
  </div>
  ${note ? `<div class="plan-card-note">${esc(note.slice(0, 110))}${note.length > 110 ? '…' : ''}</div>` : ''}
  <div class="plan-card-meta">
    <span>交付 ${shortDay(task.dueDate)}</span>
    <span>${task.status === 'doing' ? '剩余 ' + hours(task.remainingHours) + 'h' : '工时 ' + hours(task.estimatedHours) + 'h'}</span>
    <span>排期 ${shortDay(task.plannedStart)}–${shortDay(task.plannedFinish)}</span>
    <span class="plan-card-project">${esc(task.project || '未分类')}</span>
  </div>
  <div class="plan-card-actions">
    ${task.status === 'done'
      ? '<button type="button" data-act="task-todo">重新打开</button>'
      : `<button type="button" data-act="task-done">完成</button><button type="button" data-act="task-${task.status === 'doing' ? 'todo' : 'doing'}">${task.status === 'doing' ? '暂停' : '开始'}</button>`}
    <button type="button" data-act="task-log">记工时</button>
    <button type="button" data-act="task-edit">编辑</button>
    <button type="button" data-act="task-del">删除</button>
  </div>
</article>`;
  }

  function listHtml() {
    const items = D.viewTasks(plan.data, plan.view, plan.filters, base());
    if (!items.length) {
      return plan.view === 'completed'
      ? emptyState({icon: 'check', title: '还没有已完成的事项', hint: '完成一条事项后，它会出现在这里，方便回看。'})
      : emptyState({
        icon: 'grid',
        title: '这里还没有事项',
        hint: '在上方输入框写一条，支持换行，Ctrl+Enter 或点「添加」直接保存。',
        action: '<button type="button" class="primary plan-btn" data-act="focus-composer">＋ 新建事项</button>'
      });
    }
    return items.map(taskCard).join('');
  }

  /* ---------------------------------------------------------------- 渲染：日历 */
  function calendarHtml() {
    const month = new Date(plan.calendarCursor.getFullYear(), plan.calendarCursor.getMonth(), 1);
    const monthKey = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`;
    const start = D.addDays(month, -((month.getDay() + 6) % 7));
    const tasks = D.viewTasks(plan.data, 'all', plan.filters, base());
    const order = new Map(tasks.map((task, index) => [task.id, index]));
    const byDate = new Map();
    const monthIds = new Set();
    tasks.forEach(task => Object.entries(D.calendarEntries(task)).forEach(([date, entry]) => {
      if (!byDate.has(date)) byDate.set(date, []);
      byDate.get(date).push({task, entry});
      if (date.slice(0, 7) === monthKey) monthIds.add(task.id);
    }));
    byDate.forEach(items => items.sort((a, b) => order.get(a.task.id) - order.get(b.task.id)));
    const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    let cells = weekdays.map(name => `<div class="plan-cal-weekday">${name}</div>`).join('');
    const today = todayYmd();
    for (let index = 0; index < 42; index += 1) {
      const day = D.addDays(start, index);
      const ymd = D.fmt(day);
      const outside = day.getMonth() !== month.getMonth();
      const items = byDate.get(ymd) || [];
      const visible = items.slice(0, 4);
      const more = items.length - visible.length;
      const chips = visible.map(({task, entry}) => {
        const state = task.status === 'doing' ? 'doing' : entry.due ? 'due' : (D.isOverdue(task, base()) ? 'overdue' : '');
        const meta = [entry.hours > 0 ? hours(entry.hours) + 'h' : '', entry.due ? '交付' : '', task.status === 'doing' ? '进行中' : ''].filter(Boolean).join(' · ');
        return `<button type="button" class="plan-cal-item ${state}" data-task="${attr(task.id)}" title="${attr(task.title)}${meta ? ' · ' + attr(meta) : ''}"><span class="plan-cal-item-title">${esc(task.title)}</span><span class="plan-cal-item-meta">${esc(meta)}</span></button>`;
      }).join('');
      cells += `<div class="plan-cal-day${outside ? ' outside' : ''}${ymd === today ? ' today' : ''}${D.isWorkday(day, plan.data.settings) ? '' : ' rest'}">
  <div class="plan-cal-head"><span>${day.getDate()}</span>${!outside && !D.isWorkday(day, plan.data.settings) ? '<em>休息</em>' : ''}</div>
  <div class="plan-cal-items">${chips}${more > 0 ? `<span class="plan-cal-more">+${more} 项</span>` : ''}</div>
</div>`;
    }
    return `<section class="plan-calendar">
  <div class="plan-cal-toolbar">
    <h2>${month.getFullYear()} 年 ${month.getMonth() + 1} 月</h2>
    <span class="plan-cal-meta">${monthIds.size} 个事项 · 按排期日期与交付日期显示</span>
    <div class="plan-cal-actions">
      <button type="button" data-act="cal-prev" aria-label="上个月">‹</button>
      <button type="button" data-act="cal-today">回到今天</button>
      <button type="button" data-act="cal-next" aria-label="下个月">›</button>
    </div>
  </div>
  <div class="plan-cal-grid">${cells}</div>
  <div class="plan-cal-legend"><span><i></i>待办</span><span><i class="doing"></i>进行中</span><span><i class="due"></i>交付日</span><span><i class="overdue"></i>逾期</span></div>
</section>`;
  }

  /* ---------------------------------------------------------------- 渲染：需求池 */
  function demandCard(demand) {
    const linked = (demand.taskIds || []).length;
    return `<article class="plan-demand${plan.demandId === demand.id ? ' sel' : ''}" data-demand="${attr(demand.id)}" draggable="true" tabindex="0">
  <div class="plan-demand-top">
    <span class="plan-demand-title">${esc(demand.title)}</span>
    <span class="plan-pill ${D.demandPriorityClass(demand.priority)}">${D.demandPriorityLabel(demand.priority)}</span>
  </div>
  <div class="plan-demand-meta">
    <span>${esc(D.productName(plan.data, demand.productLineId))}</span>
    <span>${D.demandStatusLabel(demand.status)}</span>
    ${demand.targetVersion ? `<span>版本 ${esc(demand.targetVersion)}</span>` : ''}
    ${linked ? `<span>关联 ${linked} 个事项</span>` : ''}
  </div>
  ${demand.problem ? `<div class="plan-demand-note">${esc(demand.problem.slice(0, 90))}${demand.problem.length > 90 ? '…' : ''}</div>` : ''}
</article>`;
  }

  function demandsHtml() {
    const items = D.visibleDemands(plan.data, plan.demandFilters);
    if (!items.length) {
      const filters = plan.demandFilters || {};
      const filtered = Boolean(filters.search || filters.product || filters.status || filters.priority);
      if (filtered) return emptyState({
        icon: 'search',
        title: '当前筛选下没有需求',
        hint: '换个关键词，或把状态、优先级放宽一些。',
        action: '<button type="button" class="plan-btn" data-act="demand-reset-filters">清空筛选</button>'
      });
      return emptyState({
        icon: 'folder',
        title: '需求池还是空的',
        hint: '客户问题、竞品压力、老板的想法，先记成一条需求，之后再评估、拆解成可排期事项。',
        action: '<button type="button" class="primary plan-btn" data-act="new-demand">＋ 新增需求</button>'
      });
    }
    if (plan.demandView !== 'board') return `<div class="plan-demand-list">${items.map(demandCard).join('')}</div>`;
    return `<div class="plan-board">${D.DEMAND_STATUSES.map(column => {
      const columnItems = items.filter(demand => demand.status === column.id);
      return `<div class="plan-board-col" data-demand-col="${column.id}">
  <div class="plan-board-head"><strong>${column.label}</strong><span>${columnItems.length}</span></div>
  <div class="plan-board-body" data-demand-drop="${column.id}">${columnItems.map(demandCard).join('') || '<div class="plan-board-empty">拖到这里</div>'}</div>
</div>`;
    }).join('')}</div>`;
  }

  /* ---------------------------------------------------------------- 渲染：右侧详情 */
  function facts(rows) {
    return `<dl class="plan-facts">${rows.filter(Boolean).map(([key, value]) => `<div><dt>${esc(key)}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
  }

  function taskDetail(task) {
    const proximity = D.dueProximity(task, base());
    const demand = task.demandId ? plan.data.demands.find(item => item.id === task.demandId) : null;
    const note = D.sanitizeNote(task.note);
    // 和需求抽屉同一套标题规格：一句话的标题不折，整段话的标题折两行
    const taskTitle = String(task.title || '').trim();
    const foldable = taskTitle.length > 34 || taskTitle.includes('\n');
    return `<div class="plan-detail">
  <div class="plan-detail-head">
    <span class="plan-detail-kind">事项</span>
    <h2 class="plan-detail-title${foldable ? ' is-folded' : ''}">${esc(taskTitle)}</h2>
    ${foldable ? '<button type="button" class="plan-title-fold" data-act="detail-fold" aria-expanded="false">展开全文</button>' : ''}
    <div class="plan-detail-tags">
      <span class="plan-pill ${PRIORITY_CLASS[task.priority] || 'p-mid'}">${esc(task.priority)}</span>
      <span class="plan-pill q-${D.quadrantOf(task)}">${D.QUADRANT_LABELS[D.quadrantOf(task)]}</span>
      ${task.status === 'done' ? '<span class="plan-pill ok">已完成</span>' : task.status === 'doing' ? '<span class="plan-pill ok">进行中</span>' : '<span class="plan-pill lock">待办</span>'}
      ${proximity.tier === 'overdue' ? '<span class="plan-pill warn">逾期</span>' : proximity.tier === 'todaydue' ? '<span class="plan-pill warn">今天到期</span>' : ''}
      ${task.locked ? '<span class="plan-pill lock">已锁定排期</span>' : ''}
    </div>
  </div>
  <section class="plan-dsec">
    <h3 class="plan-section-title">基本信息</h3>
    ${facts([
    ['分类', esc(task.project || '未分类')],
    ['交付日期', esc(task.dueDate || '—')],
    ['工时', '预估 ' + hours(task.estimatedHours) + 'h · 已记 ' + hours(task.loggedHours) + 'h · 剩余 ' + hours(task.remainingHours) + 'h'],
    ['计划排期', Array.isArray(task.slots) && task.slots.length ? esc(task.slots.map(slot => shortDay(slot.date) + ' ' + hours(slot.hours) + 'h').join('、')) : '—'],
    task.delay > 0 ? ['预计延期', `<span class="plan-warn-text">${task.delay} 天</span>`] : null,
    demand ? ['所属需求', `<button type="button" class="plan-link" data-act="open-demand" data-demand="${attr(demand.id)}">${esc(demand.title)}</button>`] : null,
    ['创建时间', esc(String(task.createdAt || '').slice(0, 16).replace('T', ' '))],
    task.completedAt ? ['完成时间', esc(String(task.completedAt).slice(0, 16).replace('T', ' '))] : null
  ])}
  </section>
  <section class="plan-dsec">
    <h3 class="plan-section-title">说明</h3>${note ? `<div class="plan-note">${note}</div>` : '<p class="plan-block-empty">还没有说明，点下面「编辑」补充背景与上下文</p>'}
  </section>
  <div class="plan-detail-actions">
    <div class="plan-detail-status">
      ${task.status === 'done'
        ? '<button type="button" class="plan-btn" data-act="task-todo">重新打开</button>'
        : `<button type="button" class="primary plan-btn" data-act="task-done">标记完成</button>${task.status === 'todo' ? '<button type="button" class="plan-btn" data-act="task-doing">开始做</button>' : ''}`}
    </div>
    <div class="plan-detail-tools">
      <button type="button" class="plan-btn" data-act="task-log">记工时</button>
      <button type="button" class="plan-btn" data-act="task-edit">编辑</button>
      ${task.status !== 'done' ? `<button type="button" class="plan-btn" data-act="${task.locked ? 'task-unlock' : 'task-lock'}">${task.locked ? '解除锁定' : '锁定排期'}</button>` : ''}
      <button type="button" class="plan-btn danger" data-act="task-del">删除</button>
    </div>
  </div>
</div>`;
  }

  function taskEditor(task) {
    return `<form class="plan-detail plan-editor" id="planTaskEditor">
  <label class="plan-field"><span>标题</span><textarea id="editTitle" rows="3">${esc(task.title)}</textarea></label>
  <div class="plan-editor-grid">
    <label class="plan-field"><span>重要 / 紧急</span><select id="editQuadrant">${Object.entries(D.QUADRANT_LABELS).map(([key, label]) => `<option value="${key}"${D.quadrantOf(task) === key ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
    <label class="plan-field"><span>预估工时(h)</span><input id="editHours" type="number" min="0.5" step="0.5" value="${hours(task.estimatedHours)}" /></label>
    <label class="plan-field"><span>交付日期</span><input id="editDue" type="date" value="${attr(task.dueDate)}" /></label>
    <label class="plan-field"><span>分类</span><input id="editProject" list="planProjectList" value="${attr(task.project)}" /></label>
  </div>
  <div class="plan-field"><span>说明</span>
    ${rtBar()}
    <div class="plan-rt" id="editNote" contenteditable="true" role="textbox" aria-multiline="true">${D.sanitizeNote(task.note)}</div>
  </div>
  <div class="plan-detail-actions">
    <button type="submit" class="primary plan-btn">保存</button>
    <button type="button" class="plan-btn" data-act="task-cancel">取消</button>
  </div>
</form>`;
  }

  /**
   * 需求详情（只读态）。
   * 层级只有三层：类型 → 标题 → 分组；每个分组 = 一个小标题 + 内容，左边缘对齐同一条线。
   * 没有内容的字段不各占一块，合并成一行「待补充」，避免空状态把版面撑满。
   */
  function demandDetail(demand) {
    const isDraft = !plan.data.demands.some(item => item.id === demand.id);
    const lines = plan.data.settings.productLines || [];
    const linked = (demand.taskIds || []).map(id => plan.data.tasks.find(task => task.id === id)).filter(Boolean);
    const windowDays = demand.plannedStart && demand.plannedFinish ? D.spanDays(demand.plannedStart, demand.plannedFinish) : 0;
    if (!plan.demandEditing) {
      const productName = D.productName(plan.data, demand.productLineId);
      const title = String(demand.title || '').trim();
      // 标题被塞进整段描述时最多两行，多了给「展开全文」，别让正文挤掉重点
      const foldable = title.length > 34 || title.includes('\n');
      const sections = [
        {label: '客户问题', body: demand.problem ? `<p class="plan-block-body">${esc(demand.problem)}</p>` : ''},
        {label: '期望结果', body: demand.outcome ? `<p class="plan-block-body">${esc(demand.outcome)}</p>` : ''},
        {label: '验收标准', body: D.sanitizeNote(demand.acceptanceCriteria) ? `<div class="plan-rt readonly">${D.sanitizeNote(demand.acceptanceCriteria)}</div>` : ''},
        {label: '需求说明', body: D.sanitizeNote(demand.description) ? `<div class="plan-rt readonly">${D.sanitizeNote(demand.description)}</div>` : ''}
      ].filter(section => Boolean(section.body));
      // 「—」不再占一行：所有空字段汇总到这条提示里
      const missing = [
        productName ? '' : '产品线',
        demand.source ? '' : '来源',
        demand.targetVersion ? '' : '目标版本',
        ...['客户问题', '期望结果', '验收标准', '需求说明'].filter(label => !sections.some(section => section.label === label))
      ].filter(Boolean);
      return `<div class="plan-detail plan-detail--demand">
  <div class="plan-detail-head">
    <span class="plan-detail-kind">需求</span>
    <h2 class="plan-detail-title${foldable ? ' is-folded' : ''}">${esc(title)}</h2>
    ${foldable ? '<button type="button" class="plan-title-fold" data-act="detail-fold" aria-expanded="false">展开全文</button>' : ''}
    <div class="plan-detail-tags">
      <span class="plan-pill ${D.demandPriorityClass(demand.priority)}">优先级 ${D.demandPriorityLabel(demand.priority)}</span>
      <span class="plan-pill status-${attr(demand.status)}">${D.demandStatusLabel(demand.status)}</span>
    </div>
  </div>
  <section class="plan-dsec">
    <h3 class="plan-section-title">基本信息</h3>
    ${facts([
      productName ? ['产品线', esc(productName)] : null,
      demand.source ? ['来源', esc(demand.source)] : null,
      demand.targetVersion ? ['目标版本', esc(demand.targetVersion)] : null,
      ['更新时间', esc(String(demand.updatedAt || '').slice(0, 16).replace('T', ' '))]
    ])}
  </section>
  <section class="plan-dsec plan-dsec--window">
    <h3 class="plan-section-title">期望窗口${windowDays ? `<span class="plan-dsec-badge">共 ${windowDays} 天</span>` : ''}</h3>
    ${demand.plannedStart || demand.plannedFinish || plan.windowEditing
      ? `<div class="plan-window-row">
      <label class="plan-field"><span>开始</span><input type="date" id="demandWindowStart" value="${attr(demand.plannedStart || '')}" /></label>
      <label class="plan-field"><span>完成</span><input type="date" id="demandWindowFinish" value="${attr(demand.plannedFinish || '')}" /></label>
      ${demand.plannedStart || demand.plannedFinish ? '<button type="button" class="plan-window-clear" data-act="demand-window-clear">清除</button>' : ''}
    </div>
    <p class="plan-block-hint">${demand.plannedStart || demand.plannedFinish ? '也可以在甘特图上拖条的两端改长度' : '在甘特图上按住拖动即可圈定区间，或直接填日期'}</p>`
      : '<div class="plan-window-empty"><span>未设置</span><button type="button" class="plan-window-set" data-act="demand-window-edit">设置窗口</button></div>'}
  </section>
  ${sections.map(section => `<section class="plan-dsec"><h3 class="plan-section-title">${section.label}</h3>${section.body}</section>`).join('')}
  ${missing.length ? `<div class="plan-missing"><span>待补充：${esc(missing.join('、'))}</span><button type="button" class="plan-missing-add" data-act="demand-edit">补充</button></div>` : ''}
  <section class="plan-dsec">
    <h3 class="plan-section-title">关联事项${linked.length ? `<span class="plan-dsec-badge">${linked.length}</span>` : ''}</h3>
    ${linked.length
      ? `<ul class="plan-link-list">${linked.map(task => `<li>
      <button type="button" class="plan-entity" data-act="open-task" data-task="${attr(task.id)}">
        <span class="plan-entity-main">${esc(task.title)}</span>
        <span class="plan-entity-meta">${esc(TASK_STATE[task.status] || '待办')} · 预估 ${hours(task.estimatedHours)}h${task.dueDate ? ' · 交付 ' + esc(task.dueDate) : ''}</span>
        <span class="plan-entity-go" aria-hidden="true">›</span>
      </button>
      <button type="button" class="plan-unlink" data-act="demand-unlink" data-task="${attr(task.id)}" title="取消关联" aria-label="取消关联">×</button>
    </li>`).join('')}</ul>`
      : '<p class="plan-block-empty">还没有关联事项</p>'}
  </section>
  <div class="plan-detail-actions">
    <div class="plan-detail-status">
      <button type="button" class="primary plan-btn" data-act="demand-to-task">拆解成事项</button>
    </div>
    <div class="plan-detail-tools">
      <button type="button" class="plan-btn plan-btn--text" data-act="demand-link-task">关联已有事项</button>
      <button type="button" class="plan-btn plan-btn--text" data-act="demand-edit">编辑</button>
      <details class="plan-more">
        <summary class="plan-btn plan-btn--text">更多</summary>
        <div class="plan-more-menu"><button type="button" data-act="demand-del">删除需求</button></div>
      </details>
    </div>
  </div>
</div>`;
    }
    const titleLength = String(demand.title || '').trim().length;
    return `<form class="plan-detail plan-detail--demand plan-editor" id="planDemandEditor">
  <label class="plan-field plan-field--title"><span>需求标题</span><textarea id="demandTitle" rows="2" maxlength="200" placeholder="一句话说清楚，例如「需求池要能按产品线筛选」">${esc(demand.title)}</textarea><em class="plan-field-count${titleLength > 60 ? ' is-over' : ''}" data-title-count>${titleLength} / 60</em></label>
  <div class="plan-editor-grid">
    <label class="plan-field"><span>产品线</span><select id="demandProductLine">${lines.map(line => `<option value="${attr(line.id)}"${demand.productLineId === line.id ? ' selected' : ''}>${esc(line.name)}${line.active ? '' : '（停用）'}</option>`).join('')}${lines.length ? '' : '<option value="">请先在设置里添加产品线</option>'}</select></label>
    <label class="plan-field"><span>状态</span><select id="demandStatusField">${D.DEMAND_STATUSES.map(item => `<option value="${item.id}"${demand.status === item.id ? ' selected' : ''}>${item.label}</option>`).join('')}</select></label>
    <label class="plan-field"><span>优先级</span><select id="demandPriorityField">${D.DEMAND_PRIORITIES.map(item => `<option value="${item.id}"${demand.priority === item.id ? ' selected' : ''}>${item.label}</option>`).join('')}</select></label>
    <label class="plan-field"><span>来源</span><input id="demandSource" value="${attr(demand.source)}" placeholder="客户 / 内部 / 数据" /></label>
    <label class="plan-field"><span>目标版本</span><input id="demandVersion" value="${attr(demand.targetVersion)}" placeholder="例如 V4.2" /></label>
  </div>
  <label class="plan-field"><span>客户问题</span><textarea id="demandProblem" rows="3" placeholder="谁在什么场景遇到什么麻烦">${esc(demand.problem)}</textarea></label>
  <label class="plan-field"><span>期望结果</span><textarea id="demandOutcome" rows="3" placeholder="做完之后，客户能多做什么">${esc(demand.outcome)}</textarea></label>
  <label class="plan-field"><span>验收标准</span><textarea id="demandAcceptance" rows="3" placeholder="怎么算做完：可验证的 1–3 条">${esc(D.cleanText(demand.acceptanceCriteria))}</textarea></label>
  <div class="plan-field"><span>需求说明</span>
    ${rtBar()}
    <div class="plan-rt" id="demandDescription" contenteditable="true" role="textbox" aria-multiline="true">${D.sanitizeNote(demand.description)}</div>
  </div>
  <div class="plan-detail-actions">
    <button type="submit" class="primary plan-btn">${isDraft ? '创建需求' : '保存'}</button>
    <button type="button" class="plan-btn" data-act="demand-cancel">取消</button>
  </div>
</form>`;
  }

  /** 富文本工具条：事项说明和需求说明共用。 */
  function rtBar() {
    return `<div class="plan-rt-bar" role="toolbar" aria-label="说明格式">
      <button type="button" data-note-cmd="bold" title="加粗"><b>B</b></button>
      <button type="button" data-note-cmd="italic" title="斜体"><i>I</i></button>
      <button type="button" data-note-cmd="underline" title="下划线"><u>U</u></button>
      <button type="button" data-note-cmd="formatBlock" data-value="h2" title="小标题">H2</button>
      <button type="button" data-note-cmd="formatBlock" data-value="blockquote" title="引用">❝</button>
      <button type="button" data-note-cmd="insertUnorderedList" title="无序列表">•≡</button>
      <button type="button" data-note-cmd="insertOrderedList" title="有序列表">1≡</button>
      <button type="button" data-note-cmd="clear-note" title="清除格式">清</button>
      <button type="button" class="plan-rt-image" data-note-cmd="insert-image" title="插入图片">🖼</button>
      <span class="plan-rt-hint">可直接粘贴或拖入图片</span>
    </div>`;
  }

  /** 把图片压到合适大小再转 dataURL，避免 planner.json 被撑爆。 */
  function imageToDataUrl(file) {
    return new Promise(resolve => {
      if (!file || !/^image\//.test(file.type || '')) { resolve(''); return; }
      if (file.size > 12 * 1024 * 1024) { toast('图片超过 12MB，换一张小一点的'); resolve(''); return; }
      const reader = new FileReader();
      reader.onload = () => {
        const image = new Image();
        image.onload = () => {
          const max = 1400;
          const scale = Math.min(1, max / Math.max(image.width || 1, image.height || 1));
          const width = Math.max(1, Math.round((image.width || 1) * scale));
          const height = Math.max(1, Math.round((image.height || 1) * scale));
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext('2d');
          context.fillStyle = '#fff';
          context.fillRect(0, 0, width, height);
          context.drawImage(image, 0, 0, width, height);
          const keepPng = /png/i.test(file.type) && file.size < 400 * 1024;
          const url = keepPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.85);
          resolve({url, width, height});
        };
        image.onerror = () => resolve('');
        image.src = String(reader.result || '');
      };
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
  }
  /** 把图片插到当前光标位置。 */
  function insertImage(editor, picture) {
    if (!editor || !picture || !picture.url) return;
    editor.focus();
    // 选区折叠到末尾：光标在哪就插在哪，选中一段文字时也不会被图片顶掉。
    const selection = document.getSelection();
    if (selection) {
      const range = selection.rangeCount && editor.contains(selection.anchorNode) ? selection.getRangeAt(0) : null;
      const caret = document.createRange();
      if (range) { caret.setStart(range.endContainer, range.endOffset); caret.collapse(true); }
      else { caret.selectNodeContents(editor); caret.collapse(false); }
      selection.removeAllRanges();
      selection.addRange(caret);
    }
    const size = picture.width && picture.height ? ` width="${picture.width}" height="${picture.height}"` : '';
    document.execCommand('insertHTML', false, `<img src="${picture.url}" alt=""${size}>`);
    toast('已插入图片');
  }

  /** 点工具条里的图片按钮：弹系统选图框。 */
  function pickImage(editor) {
    plan.rtTarget = editor;
    let input = plan.host.querySelector('#noteImageFile');
    if (!input) {
      input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.id = 'noteImageFile';
      input.hidden = true;
      plan.host.append(input);
      input.addEventListener('change', async () => {
        const chosen = input.files && input.files[0];
        if (!chosen) return;
        const picture = await imageToDataUrl(chosen);
        insertImage(plan.rtTarget, picture);
        input.remove();
        plan.rtTarget = null;
      });
    }
    input.value = '';
    input.click();
  }

  /* ---------------------------------------------------------------- 看大图 */
  function lightboxKey(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeLightbox();
  }

  function closeLightbox() {
    document.querySelectorAll('.plan-lightbox').forEach(node => node.remove());
    document.removeEventListener('keydown', lightboxKey, true);
  }

  /** 只读说明里的缩略图点开后铺满屏幕看细节。 */
  function openLightbox(src, alt) {
    if (!src) return;
    closeLightbox();
    const box = document.createElement('div');
    box.className = 'plan-lightbox';
    box.id = 'planLightbox';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', alt || '图片预览');
    const picture = document.createElement('img');
    picture.src = src;
    picture.alt = alt || '';
    const hint = document.createElement('div');
    hint.className = 'plan-lightbox-hint';
    hint.textContent = '点任意位置或按 Esc 关闭';
    box.append(picture, hint);
    box.addEventListener('click', closeLightbox);
    document.body.append(box);
    document.addEventListener('keydown', lightboxKey, true);
  }

  /** 粘贴 / 拖入图片。 */
  function wireRichPaste(host) {
    const editorOf = node => node && node.closest ? node.closest('.plan-rt[contenteditable="true"]') : null;
    host.addEventListener('paste', async event => {
      const editor = editorOf(event.target);
      if (!editor) return;
      const items = [...(event.clipboardData?.items || [])];
      const file = items.map(item => (item.kind === 'file' ? item.getAsFile() : null)).find(Boolean);
      if (!file) return;
      event.preventDefault();
      insertImage(editor, await imageToDataUrl(file));
    });
    host.addEventListener('dragover', event => {
      if (editorOf(event.target)) event.preventDefault();
    });
    host.addEventListener('drop', async event => {
      const editor = editorOf(event.target);
      if (!editor) return;
      const files = [...(event.dataTransfer?.files || [])].filter(file => /^image\//.test(file.type || ''));
      if (!files.length) return;
      event.preventDefault();
      for (const file of files) insertImage(editor, await imageToDataUrl(file));
    });
  }

  /** 关联已有事项：在详情栏里搜索挑选，替代原来的原生 prompt。 */
  function linkCandidates() {
    const keyword = String(plan.linker ? plan.linker.query : '').trim().toLowerCase();
    return plan.data.tasks
      .filter(task => !task.demandId)
      .filter(task => !keyword || String(task.title).toLowerCase().includes(keyword));
  }

  function linkPickerHtml() {
    const candidates = linkCandidates();
    const index = Math.min(Math.max(plan.linker.index || 0, 0), Math.max(candidates.length - 1, 0));
    plan.linker.index = index;
    return `<div class="plan-detail plan-linker">
  <div class="plan-detail-head"><h2>关联已有事项</h2></div>
  <label class="plan-field"><span>搜索标题</span><input id="linkerSearch" autocomplete="off" placeholder="输入标题关键词，↑↓ 选择，回车关联" value="${attr(plan.linker.query || '')}" /></label>
  <p class="plan-muted plan-linker-hint">${candidates.length ? '共 ' + candidates.length + ' 条可关联事项' : ''}</p>
  ${candidates.length ? '' : emptyState({plain: true, icon: 'search', title: '没有匹配的事项', hint: '换个关键词试试；还没有事项的话，可以先去「全部」里建一条。'})}
  <ul class="plan-linker-list" role="listbox" aria-label="可关联事项">
    ${candidates.map((task, position) => `<li><button type="button" class="plan-linker-item${position === index ? ' active' : ''}" role="option" aria-selected="${position === index ? 'true' : 'false'}" data-act="linker-pick" data-task="${attr(task.id)}">
      <span class="plan-linker-title">${esc(task.title)}</span>
      <span class="plan-linker-meta">${esc(D.QUADRANT_LABELS[D.quadrantOf(task)] || '')} · ${hours(task.estimatedHours)}h${task.dueDate ? ' · 交付 ' + esc(task.dueDate) : ''}</span>
    </button></li>`).join('')}
  </ul>
  <div class="plan-detail-actions"><button type="button" class="plan-btn" data-act="linker-cancel">取消</button></div>
</div>`;
  }

  function sideHtml() {
    if (!plan.data) return emptyState({plain: true, icon: 'clock', title: '正在读取数据…', hint: '稍等一下，马上就好。'});
    if (plan.linker) return linkPickerHtml();
    if (plan.view === 'gantt') {
      const task = plan.selectedId ? plan.data.tasks.find(item => item.id === plan.selectedId) : null;
      if (task) return plan.editing ? taskEditor(task) : taskDetail(task);
      const demand = plan.demandId ? plan.data.demands.find(item => item.id === plan.demandId) : null;
      return demand
      ? demandDetail(demand)
      : emptyState({plain: true, icon: 'gantt', title: '点一行看详情', hint: '点需求行看需求详情，点子事项条看事项详情；轨道上按住拖动就能圈期望窗口。'});
    }
    if (plan.view === 'demands') {
      const demand = plan.demandDraft || (plan.demandId ? plan.data.demands.find(item => item.id === plan.demandId) : null);
      return demand
      ? demandDetail(demand)
      : emptyState({plain: true, icon: 'folder', title: '还没有选中需求', hint: '点左边任意一条需求查看详情，或点右上角「新增需求」。'})
    }
    const task = plan.selectedId ? plan.data.tasks.find(item => item.id === plan.selectedId) : null;
    if (!task) return emptyState({plain: true, icon: 'grid', title: '还没有选中事项', hint: '点左边任意一条事项查看详情与操作。'})
    return plan.editing ? taskEditor(task) : taskDetail(task);
  }

  /* ---------------------------------------------------------------- 渲染入口 */
  // 列表被筛选后，被筛掉的那条不该还开着详情（否则抽屉会盖住空状态）。
  function pruneSelection() {
    if (!plan.data || plan.demandEditing || plan.linker) return;
    if (plan.view === 'demands' || plan.view === 'gantt') {
      if (plan.demandId) {
        const visible = D.visibleDemands(plan.data, plan.demandFilters);
        if (!visible.some(item => item.id === plan.demandId)) plan.demandId = '';
      }
    } else if (plan.selectedId && !plan.editing) {
      const visible = D.viewTasks(plan.data, plan.view, plan.filters, base());
      if (!visible.some(item => item.id === plan.selectedId)) plan.selectedId = '';
    }
  }

  function render() {
    const host = plan.host;
    if (!host || !plan.data) return;
    pruneSelection();
    host.innerHTML = shell();
    const body = host.querySelector('#planBody');
    const side = host.querySelector('#planSideBody');
    if (plan.view === 'calendar') body.innerHTML = calendarHtml();
    else if (plan.view === 'demands') body.innerHTML = demandsHtml();
    else if (plan.view === 'gantt') body.innerHTML = gantt().viewHtml();
    else body.innerHTML = listHtml();
    side.innerHTML = sideHtml();
    host.querySelector('.plan-layout').classList.toggle('has-selection', Boolean(side.querySelector('.plan-detail')));
    if (plan.linker) { const input = side.querySelector('#linkerSearch'); if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length) } }
    if (plan.view === 'gantt') gantt().afterRender(host);
    renderSidebarNav();
  }

  /* ---------------------------------------------------------------- 编辑动作 */
  function setStatus(task, status) {
    task.status = status;
    task.updatedAt = new Date().toISOString();
    if (status === 'done') {
      task.completedAt = new Date().toISOString();
      task.remainingHours = 0;
    } else {
      task.completedAt = null;
      if (status === 'todo' && !task.remainingHours) task.remainingHours = task.estimatedHours;
    }
    commit();
  }

  function deleteTask(task) {
    if (!window.confirm(`删除事项「${task.title}」？`)) return;
    plan.data.tasks = plan.data.tasks.filter(item => item.id !== task.id);
    plan.data.demands.forEach(demand => { demand.taskIds = (demand.taskIds || []).filter(id => id !== task.id); });
    if (plan.selectedId === task.id) { plan.selectedId = ''; plan.editing = false; }
    commit();
    toast('事项已删除');
  }

  /** 期望窗口：甘特上拖出来之后，还能在详情里改日期/清掉。 */
  function setDemandWindow(which, value) {
    const demand = plan.demandDraft || (plan.demandId ? plan.data.demands.find(item => item.id === plan.demandId) : null);
    if (!demand) return;
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? value : '';
    if (which === 'start') {
      demand.plannedStart = day;
      if (day && (!demand.plannedFinish || demand.plannedFinish < day)) demand.plannedFinish = day;
    } else {
      demand.plannedFinish = day;
      if (day && (!demand.plannedStart || demand.plannedStart > day)) demand.plannedStart = day;
    }
    demand.updatedAt = new Date().toISOString();
    commit({reschedule: false});
    toast(`期望窗口：${demand.plannedStart || '—'} → ${demand.plannedFinish || '—'}`);
  }

  function lockTask(task, on) {
    task.locked = on;
    if (on) {
      task.lockedSlots = (Array.isArray(task.slots) && task.slots.length ? task.slots.map(slot => ({...slot})) : []);
      if (!task.lockedSlots.length) {
        const need = task.status === 'doing' ? task.remainingHours : task.estimatedHours;
        const slots = [];
        let remain = Number(need) || 0;
        let cursor = base();
        const capacity = Number(plan.data.settings.dailyHours) || 8;
        while (remain > 0 && slots.length < 300) {
          if (D.isWorkday(cursor, plan.data.settings)) {
            const take = Math.min(remain, capacity);
            slots.push({date: D.fmt(cursor), hours: take});
            remain -= take;
          }
          cursor = D.addDays(cursor, 1);
        }
        task.lockedSlots = slots;
      }
    }
    commit({reschedule: false});
    toast(on ? '已锁定当前排期' : '已解除锁定');
  }

  function logToTimesheet(task) {
    const hours = Number(task.remainingHours || task.estimatedHours || 0);
    prefillDaily({title: task.title, hours, project: task.project || '', note: D.cleanText(task.note)});
  }

  function quickAdd() {
    const title = plan.composer.title.trim();
    if (!title) { toast('请输入事项内容'); return; }
    const quadrant = plan.composer.quadrant;
    const mapped = D.quadrantToImpUrg(quadrant);
    const estimate = Math.max(0.5, Number(plan.composer.hours) || 0.5);
    const now = new Date().toISOString();
    const task = {
      id: uid('t'),
      title,
      note: '',
      priority: D.quadrantPriority(quadrant),
      importance: mapped.imp,
      urgency: mapped.urg,
      estimatedHours: estimate,
      loggedHours: 0,
      remainingHours: estimate,
      dueDate: plan.composer.due || '',
      dueTime: '',
      plannedStart: null,
      plannedFinish: null,
      project: plan.composer.project.trim() || '未分类',
      status: 'todo',
      locked: false,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      demandId: ''
    };
    plan.data.tasks.unshift(task);
    plan.composer = {...plan.composer, title: '', due: '', project: ''};
    plan.selectedId = task.id;
    plan.composerOpen = false;
    commit();
    toast('已添加事项并重新排期');
  }

  function saveTaskEditor(task, form) {
    const title = form.querySelector('#editTitle').value.trim();
    if (!title) { toast('请输入事项标题'); return; }
    const quadrant = form.querySelector('#editQuadrant').value;
    const mapped = D.quadrantToImpUrg(quadrant);
    const estimate = Math.max(0.5, Number(form.querySelector('#editHours').value) || 0.5);
    const previous = Number(task.estimatedHours) || 0;
    task.title = title;
    task.importance = mapped.imp;
    task.urgency = mapped.urg;
    task.priority = D.quadrantPriority(quadrant);
    task.estimatedHours = estimate;
    task.remainingHours = task.status === 'done' ? 0 : Math.max(0, Number(task.remainingHours) + (estimate - previous));
    task.dueDate = form.querySelector('#editDue').value || '';
    task.project = form.querySelector('#editProject').value.trim() || '未分类';
    task.note = D.sanitizeNote(form.querySelector('#editNote').innerHTML);
    task.updatedAt = new Date().toISOString();
    if (task.locked) task.locked = false;
    plan.editing = false;
    commit();
    toast('事项已保存');
  }

  function saveDemandEditor(demand, form) {
    const title = form.querySelector('#demandTitle').value.trim();
    if (!title) { toast('请输入需求标题'); return; }
    const now = new Date().toISOString();
    demand.title = title;
    demand.productLineId = form.querySelector('#demandProductLine').value;
    demand.status = form.querySelector('#demandStatusField').value;
    demand.priority = form.querySelector('#demandPriorityField').value;
    demand.source = form.querySelector('#demandSource').value.trim();
    demand.targetVersion = form.querySelector('#demandVersion').value.trim();
    demand.problem = form.querySelector('#demandProblem').value.trim();
    demand.outcome = form.querySelector('#demandOutcome').value.trim();
    demand.acceptanceCriteria = form.querySelector('#demandAcceptance').value.trim();
    demand.description = D.sanitizeNote(form.querySelector('#demandDescription').innerHTML);
    demand.updatedAt = now;
    demand.completedAt = demand.status === 'done' ? D.fmt(base()) : null;
    const exists = plan.data.demands.some(item => item.id === demand.id);
    if (!exists) {
      plan.data.demands.unshift(demand);
      plan.data.settings.demandOrder.unshift(demand.id);
      plan.demandId = demand.id;
      plan.demandDraft = null;
    }
    plan.demandEditing = false;
    plan.windowEditing = false;
    commit({reschedule: false});
    // 标题过长不拦着保存，但要说清后果：详情页的视觉重心就是标题
    const longTitle = title.length > 60;
    toast((exists ? '需求已保存' : '需求已创建') + (longTitle ? '。标题偏长，建议压成一句话，细节放进「客户问题」' : ''));
  }

  function deleteDemand(demand) {
    if (!window.confirm(`删除需求「${demand.title}」？关联事项不会被删除。`)) return;
    (demand.taskIds || []).forEach(id => {
      const task = plan.data.tasks.find(item => item.id === id);
      if (task) task.demandId = '';
    });
    plan.data.demands = plan.data.demands.filter(item => item.id !== demand.id);
    plan.data.settings.demandOrder = (plan.data.settings.demandOrder || []).filter(id => id !== demand.id);
    plan.demandId = '';
    plan.demandDraft = null;
    plan.demandEditing = false;
    commit({reschedule: false});
    toast('需求已删除');
  }

  function demandToTask(demand) {
    const now = new Date().toISOString();
    const mapped = D.quadrantToImpUrg('q2');
    const line = (plan.data.settings.productLines || []).find(item => item.id === demand.productLineId);
    const task = {
      id: uid('t'),
      title: demand.title,
      note: demand.problem || demand.description || '',
      priority: '中',
      importance: mapped.imp,
      urgency: mapped.urg,
      estimatedHours: 2,
      loggedHours: 0,
      remainingHours: 2,
      dueDate: '',
      dueTime: '',
      plannedStart: null,
      plannedFinish: null,
      project: line ? line.name : '未分类',
      status: 'todo',
      locked: false,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      demandId: demand.id
    };
    plan.data.tasks.unshift(task);
    demand.taskIds = [...(demand.taskIds || []).filter(id => id !== task.id), task.id];
    demand.updatedAt = now;
    if (demand.status !== 'scheduled' && window.confirm('事项已创建，是否同时把需求改为「已排期」？')) demand.status = 'scheduled';
    plan.view = 'all';
    plan.selectedId = task.id;
    plan.editing = true;
    commit();
    document.body.dataset.planPage = 'open';
    render();
    toast('已从需求拆出事项，补充工时与日期后保存');
  }

  function openLinker(demand) {
    if (!plan.data.tasks.some(task => !task.demandId)) { toast('当前没有可关联的事项'); return; }
    plan.linker = {demandId: demand.id, query: '', index: 0};
    render();
  }

  function closeLinker() {
    if (!plan.linker) return;
    plan.linker = null;
    render();
  }

  function linkTaskDemand(taskId) {
    const linker = plan.linker;
    if (!linker) return;
    const demand = plan.data.demands.find(item => item.id === linker.demandId);
    const picked = plan.data.tasks.find(item => item.id === taskId);
    if (!demand || !picked) { closeLinker(); return; }
    if (picked.demandId) { toast('这个事项已经关联了别的需求'); return; }
    picked.demandId = demand.id;
    demand.taskIds = [...(demand.taskIds || []).filter(id => id !== picked.id), picked.id];
    demand.updatedAt = new Date().toISOString();
    plan.linker = null;
    commit({reschedule: false});
    toast('已关联事项');
  }

  /* ---------------------------------------------------------------- 拖拽排序 */
  function relationTo(fromId, toId, position) {
    if (!fromId || !toId || fromId === toId) return;
    const settings = plan.data.settings;
    const relations = D.cleanRelations(settings, plan.data.tasks)
      .filter(item => item.beforeId !== fromId && item.afterId !== fromId)
      .filter(item => !(item.beforeId === toId && item.afterId === fromId));
    const relation = position === 'after'
      ? {beforeId: toId, afterId: fromId, createdAt: new Date().toISOString()}
      : {beforeId: fromId, afterId: toId, createdAt: new Date().toISOString()};
    relations.push(relation);
    // 与序事一致：如果新关系让先后关系成环，按创建时间丢掉最旧的一条，保证还能排出一个完整顺序。
    const ids = plan.data.tasks.map(task => task.id);
    while (D.relationOrder(ids, relations).length < ids.length) {
      const candidates = relations.filter(item => item !== relation);
      if (!candidates.length) break;
      const oldest = candidates.reduce((left, right) => (String(left.createdAt).localeCompare(String(right.createdAt)) <= 0 ? left : right));
      relations.splice(relations.indexOf(oldest), 1);
    }
    settings.manualRelations = relations;
    settings.sortView = 'score';
  }

  /* ---------------------------------------------------------------- 事件 */
  let escBound = false;
  /** Esc 的退出顺序与「待提交清单」抽屉一致：关联面板 → 编辑 → 关闭详情。 */
  function bindEsc() {
    if (escBound) return;
    escBound = true;
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !plan.onScreen || !plan.host) return;
      if (document.querySelector('dialog[open], .record-editor[open]')) return;
      // 大图预览打开时，Esc 只关预览，别把详情面板一起关了
      if (document.querySelector('.plan-lightbox')) return;
      const hasPanel = plan.linker || plan.composerOpen || plan.editing || plan.demandEditing || plan.demandDraft || plan.selectedId || plan.demandId;
      if (!hasPanel) return;
      event.preventDefault();
      if (plan.linker) plan.linker = null;
      else if (plan.composerOpen) plan.composerOpen = false;
      else if (plan.editing) plan.editing = false;
      else if (plan.demandDraft) { plan.demandDraft = null; plan.demandEditing = false; }
      else if (plan.demandEditing) plan.demandEditing = false;
      else { plan.selectedId = ''; plan.demandId = ''; }
      render();
    });
  }

  function wire(host) {
    bindEsc();
    wireRichPaste(host);
    gantt().attach(host);
    // 富文本按钮按下时保住选区，否则选中一段再点「加粗」焦点会被按钮抢走。
    host.addEventListener('mousedown', event => { if (event.target.closest('[data-note-cmd]')) event.preventDefault(); });
    const form = () => host.querySelector('#planComposer');
    host.addEventListener('click', event => {
      // 说明里的缩略图：点开看大图（编辑状态下点图片还是正常放光标）
      const thumb = event.target.closest('.plan-note img, .plan-rt.readonly img');
      if (thumb) { openLightbox(thumb.getAttribute('src'), thumb.getAttribute('alt') || ''); return; }
      const target = event.target.closest('[data-act]');
      if (target) {
        const action = target.dataset.act;
        if (gantt().action(action, target)) return;
        const taskId = target.closest('[data-task]')?.dataset.task || target.dataset.task || plan.selectedId;
        const task = taskId ? plan.data.tasks.find(item => item.id === taskId) : null;
        const demandId = target.closest('[data-demand]')?.dataset.demand || target.dataset.demand || plan.demandId;
        const demand = plan.demandDraft || (demandId ? plan.data.demands.find(item => item.id === demandId) : null);
        switch (action) {
          case 'focus-composer': plan.composerOpen = true; render(); host.querySelector('#planTitle')?.focus(); return;
          case 'composer-close': plan.composerOpen = false; render(); return;
          case 'sort': plan.data.settings.sortView = target.dataset.sort; commit(); return;
          case 'clear-filters':
            plan.filters = {search: '', project: '', from: '', to: ''};
            render();
            return;
          case 'task-doing': if (task) { setStatus(task, 'doing'); toast('已开始：' + task.title.slice(0, 12)) } return;
          case 'task-done': if (task) { setStatus(task, 'done'); toast('已完成：' + task.title.slice(0, 12)) } return;
          case 'task-todo': if (task) { setStatus(task, 'todo'); toast('已重新打开：' + task.title.slice(0, 12)) } return;
          case 'task-del': if (task) deleteTask(task); return;
          case 'task-log': if (task) logToTimesheet(task); return;
          case 'task-edit': plan.editing = true; render(); return;
          case 'task-cancel': plan.editing = false; render(); return;
          case 'task-lock': if (task) lockTask(task, true); return;
          case 'task-unlock': if (task) lockTask(task, false); return;
          case 'cal-prev': plan.calendarCursor = new Date(plan.calendarCursor.getFullYear(), plan.calendarCursor.getMonth() - 1, 1); render(); return;
          case 'cal-next': plan.calendarCursor = new Date(plan.calendarCursor.getFullYear(), plan.calendarCursor.getMonth() + 1, 1); render(); return;
          case 'cal-today': plan.calendarCursor = new Date(base().getFullYear(), base().getMonth(), 1); render(); return;
          case 'new-demand': {
            const lines = plan.data.settings.productLines || [];
            plan.demandDraft = {
              id: uid('d'), title: '', productLineId: lines[0] ? lines[0].id : '', source: '', status: 'inbox', priority: 'medium',
              problem: '', outcome: '', description: '', acceptanceCriteria: '', targetVersion: '', taskIds: [],
              createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), completedAt: null
            };
            plan.demandId = '';
            plan.demandEditing = true;
            plan.windowEditing = false;
            render();
            host.querySelector('#demandTitle')?.focus();
            return;
          }
          case 'demand-view': plan.demandView = target.dataset.view; plan.data.settings.demandView = plan.demandView; save(); render(); return;
          case 'demand-edit': plan.demandEditing = true; render(); return;
          case 'demand-cancel':
            if (plan.demandDraft) { plan.demandDraft = null; plan.demandEditing = false; }
            else plan.demandEditing = false;
            render();
            return;
          case 'demand-del': if (demand) deleteDemand(demand); return;
          case 'demand-to-task': if (demand) demandToTask(demand); return;
          case 'demand-link-task': if (demand) openLinker(demand); return;
          case 'demand-window-edit':
            plan.windowEditing = true;
            render();
            host.querySelector('#demandWindowStart')?.focus();
            return;
          case 'demand-window-clear':
            if (demand) {
              demand.plannedStart = '';
              demand.plannedFinish = '';
              demand.updatedAt = new Date().toISOString();
              commit({reschedule: false});
              toast('已清除期望窗口');
            }
            return;
          case 'demand-reset-filters':
            plan.demandFilters = {search: '', product: '', status: '', priority: '', sort: plan.demandFilters.sort || 'manual'};
            render();
            toast('已清空筛选');
            return;
          case 'gantt-reset-filters':
            plan.demandFilters = {search: '', product: '', status: '', priority: '', sort: plan.demandFilters.sort || 'manual'};
            render();
            toast('已清空筛选');
            return;
          case 'detail-fold': {
            // 只切标题的折叠态，不重新渲染：重渲染会丢掉滚动位置
            const head = target.closest('.plan-detail-head');
            if (!head) return;
            const opened = head.classList.toggle('is-expanded');
            target.textContent = opened ? '收起' : '展开全文';
            target.setAttribute('aria-expanded', opened ? 'true' : 'false');
            return;
          }
          case 'close-detail':
            if (plan.linker) { plan.linker = null; render(); return; }
            if (plan.editing) { plan.editing = false; render(); return; }
            if (plan.demandDraft) { plan.demandDraft = null; plan.demandEditing = false; render(); return; }
            if (plan.demandEditing) { plan.demandEditing = false; render(); return; }
            plan.selectedId = '';
            plan.demandId = '';
            render();
            return;
          case 'linker-pick': if (target.dataset.task) linkTaskDemand(target.dataset.task); return;
          case 'linker-cancel': closeLinker(); return;
          case 'demand-unlink': if (demand && task) {
            demand.taskIds = (demand.taskIds || []).filter(id => id !== task.id);
            if (task.demandId === demand.id) task.demandId = '';
            demand.updatedAt = new Date().toISOString();
            commit({reschedule: false});
            toast('已取消关联');
            return;
          }
          case 'open-task': {
            const linked = plan.data.tasks.find(item => item.id === target.dataset.task);
            if (!linked) return;
            plan.view = linked.status === 'done' ? 'completed' : 'all';
            plan.selectedId = linked.id;
            plan.demandId = '';
            plan.demandDraft = null;
            plan.demandEditing = false;
            plan.editing = false;
            render();
            return;
          }
          case 'open-demand': {
            plan.view = 'demands';
            plan.demandId = target.dataset.demand;
            plan.demandDraft = null;
            plan.selectedId = '';
            render();
            return;
          }
          case 'import': host.querySelector('#planImportFile')?.click(); return;
          case 'export': exportBackup(); return;
          case 'settings': openSettings(host); return;
          default: return;
        }
      }
      const noteButton = event.target.closest('[data-note-cmd]');
      if (noteButton) {
        event.preventDefault();
        const field = noteButton.closest('.plan-field') || host;
        const editor = field.querySelector('.plan-rt[contenteditable="true"]') || host.querySelector('#editNote');
        if (!editor) return;
        editor.focus();
        const command = noteButton.dataset.noteCmd;
        if (command === 'clear-note') { document.execCommand('removeFormat'); return; }
        if (command === 'insert-image') { pickImage(editor); return; }
        document.execCommand(command, false, noteButton.dataset.value || null);
        return;
      }
      const card = event.target.closest('[data-task]');
      if (card && !event.target.closest('[data-act]')) {
        plan.selectedId = card.dataset.task;
        plan.editing = false;
        render();
        return;
      }
      const demandCardNode = event.target.closest('[data-demand]');
      if (demandCardNode && !event.target.closest('[data-act]')) {
        plan.demandId = demandCardNode.dataset.demand;
        plan.demandDraft = null;
        plan.demandEditing = false;
        plan.windowEditing = false;
        render();
      }
    });

    host.addEventListener('submit', event => {
      const formNode = event.target;
      if (formNode.id === 'planComposer') { event.preventDefault(); quickAdd(); return; }
      if (formNode.id === 'planTaskEditor') {
        event.preventDefault();
        const task = plan.data.tasks.find(item => item.id === plan.selectedId);
        if (task) saveTaskEditor(task, formNode);
        return;
      }
      if (formNode.id === 'planDemandEditor') {
        event.preventDefault();
        const demand = plan.demandDraft || plan.data.demands.find(item => item.id === plan.demandId);
        if (demand) saveDemandEditor(demand, formNode);
      }
    });

    host.addEventListener('input', event => {
      const id = event.target.id;
      if (id === 'planTitle') plan.composer.title = event.target.value;
      else if (id === 'planHours') plan.composer.hours = event.target.value;
      else if (id === 'planDue') plan.composer.due = event.target.value;
      else if (id === 'planProject') plan.composer.project = event.target.value;
      else if (id === 'planSearch') { plan.filters.search = event.target.value; renderBodyOnly(); }
      else if (id === 'demandSearch') { plan.demandFilters.search = event.target.value; renderBodyOnly(); }
      else if (id === 'linkerSearch') { plan.linker.query = event.target.value; plan.linker.index = 0; renderSideOnly(); }
      else if (id === 'demandTitle') {
        // 标题写成长段落是「详情不好看」的头号原因，边打边提示压到一句话
        const counter = event.target.closest('.plan-field')?.querySelector('[data-title-count]');
        if (counter) {
          const length = event.target.value.trim().length;
          counter.textContent = length + ' / 60';
          counter.classList.toggle('is-over', length > 60);
        }
      }
    });

    host.addEventListener('change', event => {
      const id = event.target.id;
      if (id === 'planQuadrant') plan.composer.quadrant = event.target.value;
      else if (id === 'planProjectFilter') { plan.filters.project = event.target.value; render(); }
      else if (id === 'planFrom') { plan.filters.from = event.target.value; render(); }
      else if (id === 'planTo') { plan.filters.to = event.target.value; render(); }
      else if (id === 'demandProduct') { plan.demandFilters.product = event.target.value; render(); }
      else if (id === 'demandStatus') { plan.demandFilters.status = event.target.value; render(); }
      else if (id === 'demandPriority') { plan.demandFilters.priority = event.target.value; render(); }
      else if (id === 'demandSort') { plan.demandFilters.sort = event.target.value; render(); }
      else if (id === 'demandWindowStart' || id === 'demandWindowFinish') setDemandWindow(id === 'demandWindowStart' ? 'start' : 'finish', event.target.value);
      else if (id === 'planImportFile') importBackup(event.target.files);
    });

    host.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && event.target.id === 'planTitle') {
        event.preventDefault();
        quickAdd();
        return;
      }
      if (event.target.id === 'linkerSearch') {
        const candidates = linkCandidates();
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!candidates.length) return;
          const step = event.key === 'ArrowDown' ? 1 : -1;
          plan.linker.index = (Math.min(Math.max(plan.linker.index || 0, 0), candidates.length - 1) + step + candidates.length) % candidates.length;
          renderSideOnly();
          return;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          const picked = candidates[Math.min(Math.max(plan.linker.index || 0, 0), Math.max(candidates.length - 1, 0))];
          if (picked) linkTaskDemand(picked.id);
          return;
        }
      }
    });

    // 拖拽：事项卡片之间插入，需求卡片跨列改状态
    host.addEventListener('dragstart', event => {
      const card = event.target.closest('[data-task],[data-demand]');
      if (!card) return;
      plan.dragId = card.dataset.task || card.dataset.demand;
      card.classList.add('dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', plan.dragId);
    });
    host.addEventListener('dragend', event => {
      host.querySelectorAll('.dragging').forEach(node => node.classList.remove('dragging'));
      host.querySelectorAll('.drop-before,.drop-after,.drop-target').forEach(node => node.classList.remove('drop-before', 'drop-after', 'drop-target'));
      plan.dragId = '';
      plan.dropHint = null;
    });
    host.addEventListener('dragover', event => {
      const card = event.target.closest('[data-task],[data-demand]');
      const column = event.target.closest('[data-demand-drop]');
      if (!plan.dragId) return;
      if (card && card.dataset.task) {
        event.preventDefault();
        host.querySelectorAll('.drop-before,.drop-after').forEach(node => node.classList.remove('drop-before', 'drop-after'));
        const rect = card.getBoundingClientRect();
        const before = event.clientY < rect.top + rect.height / 2;
        card.classList.add(before ? 'drop-before' : 'drop-after');
        plan.dropHint = {id: card.dataset.task, position: before ? 'before' : 'after'};
        return;
      }
      if (column && event.target.closest('.plan-demand, [data-demand-drop]')) {
        event.preventDefault();
        host.querySelectorAll('.drop-target').forEach(node => node.classList.remove('drop-target'));
        column.closest('.plan-board-col')?.classList.add('drop-target');
      }
    });
    host.addEventListener('drop', event => {
      const column = event.target.closest('[data-demand-drop]');
      const card = event.target.closest('[data-demand]');
      if (plan.dragId && (column || card) && plan.view === 'demands') {
        event.preventDefault();
        const demand = plan.data.demands.find(item => item.id === plan.dragId);
        const status = column ? column.dataset.demandDrop : null;
        if (demand && status && demand.status !== status) {
          demand.status = status;
          demand.completedAt = status === 'done' ? D.fmt(base()) : null;
          demand.updatedAt = new Date().toISOString();
          commit({reschedule: false});
          toast('已改为「' + D.demandStatusLabel(status) + '」');
        }
        return;
      }
      if (!plan.dragId || !plan.dropHint) return;
      event.preventDefault();
      const hint = plan.dropHint;
      relationTo(plan.dragId, hint.id, hint.position);
      plan.dropHint = null;
      commit();
      toast('已记住排序关系，其他事项仍按规则自动排序');
    });
  }

  /** 只重画右侧详情，输入框焦点不丢（关联搜索时用）。 */
  function renderSideOnly() {
    const host = plan.host;
    const side = host ? host.querySelector('#planSideBody') : null;
    if (!side) return;
    side.innerHTML = sideHtml();
    host.querySelector('.plan-layout').classList.toggle('has-selection', Boolean(side.querySelector('.plan-detail')));
  }

  /** 只重画列表，输入框焦点不丢（搜索时用）。 */
  function renderBodyOnly() {
    const host = plan.host;
    if (!host) return;
    const body = host.querySelector('#planBody');
    if (!body) return;
    // 只重画列表时也要判断选中项是否还在，但不重画整页（否则搜索框会丢焦点）。
    const signature = () => (plan.demandId || '') + '|' + (plan.selectedId || '');
    const before = signature();
    pruneSelection();
    const selectionChanged = before !== signature();
    if (plan.view === 'demands') body.innerHTML = demandsHtml();
    else if (plan.view === 'gantt') { body.innerHTML = gantt().viewHtml(); gantt().afterRender(host); }
    else if (plan.view === 'calendar') return;
    else body.innerHTML = listHtml();
    if (selectionChanged) {
      const side = host.querySelector('#planSideBody');
      if (side) {
        side.innerHTML = sideHtml();
        host.querySelector('.plan-layout')?.classList.toggle('has-selection', Boolean(side.querySelector('.plan-detail')));
      }
    }
  }

  /* ---------------------------------------------------------------- 导入导出与设置 */
  async function importBackup(files) {
    const file = files && files[0];
    if (!file) return;
    const input = plan.host?.querySelector('#planImportFile');
    try {
      const text = await file.text();
      const result = await call('plannerImport', {json: text});
      plan.data = result.data;
      D.reschedule(plan.data, base());
      // 整份数据换掉了，旧的搜索/筛选会把人挡在空列表前，统一清掉。
      plan.selectedId = '';
      plan.demandId = '';
      plan.demandDraft = null;
      plan.demandEditing = false;
      plan.editing = false;
      plan.filters = {search: '', project: '', from: '', to: ''};
      plan.demandFilters = {search: '', product: '', status: '', priority: '', sort: 'manual'};
      plan.calendarCursor = new Date(base().getFullYear(), base().getMonth(), 1);
      render();
      toast(`已导入 ${result.summary.tasks} 个事项、${result.summary.demands} 个需求`);
    } catch (error) {
      toast('导入失败：' + error.message);
    } finally {
      if (input) input.value = '';
    }
  }

  async function exportBackup() {
    try {
      const result = await call('plannerExport');
      if (result && result.saved) toast('已导出到 ' + result.path);
    } catch (error) {
      toast('导出失败：' + error.message);
    }
  }

  function openSettings(host) {
    const existing = host.querySelector('#planSettings');
    if (existing) { existing.remove(); return; }
    const settings = plan.data.settings;
    const years = Object.keys(settings.holidays || {}).sort();
    const dialog = document.createElement('dialog');
    dialog.id = 'planSettings';
    dialog.className = 'plan-dialog';
    dialog.innerHTML = `<div class="plan-dialog-head"><h2>事项设置</h2><button type="button" class="plan-close" data-close aria-label="关闭">×</button></div>
  <label class="plan-field"><span>每日工时上限（h）</span><input id="setDailyHours" type="number" min="0.5" max="24" step="0.5" value="${hours(settings.dailyHours)}" /></label>
  <label class="plan-field"><span>今日已占用（h，手动填写用于排期扣减）</span><input id="setManualUsed" type="number" min="0" step="0.5" value="${hours(settings.todayManualUsed)}" /></label>
  <div class="plan-field"><span>产品线</span><div class="plan-lines" id="setLines">${(settings.productLines || []).map(line => `<div class="plan-line-row" data-line="${attr(line.id)}"><input value="${attr(line.name)}" /><label><input type="checkbox" ${line.active ? 'checked' : ''} /> 启用</label><button type="button" class="plan-unlink" data-remove-line title="删除">×</button></div>`).join('') || '<p class="plan-muted">还没有产品线</p>'}</div><button type="button" class="plan-link" id="addLine">＋ 新增产品线</button></div>
  <div class="plan-field"><span>工作日口径（法定节假日 / 调休补班，逗号分隔）</span>
    <div class="plan-holidays">${years.map(year => `<details><summary>${year}</summary>
      <label class="plan-field"><span>放假日期</span><textarea id="hol-${year}" rows="2">${esc((settings.holidays[year].holidays || []).join(','))}</textarea></label>
      <label class="plan-field"><span>调休补班</span><textarea id="mk-${year}" rows="1">${esc((settings.holidays[year].makeup || []).join(','))}</textarea></label>
    </details>`).join('')}</div>
  </div>
  <div class="plan-detail-actions"><button type="button" class="primary plan-btn" id="saveSettings">保存设置</button><button type="button" class="plan-btn" data-close>取消</button></div>`;
    host.append(dialog);
    dialog.showModal();
    dialog.querySelectorAll('[data-close]').forEach(button => button.onclick = () => dialog.remove());
    dialog.querySelector('#addLine').onclick = () => {
      settings.productLines = settings.productLines || [];
      const line = {id: uid('p'), name: '新产品线', active: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()};
      settings.productLines.push(line);
      dialog.remove();
      save();
      openSettings(host);
    };
    dialog.querySelectorAll('[data-remove-line]').forEach(button => button.onclick = () => {
      const row = button.closest('[data-line]');
      settings.productLines = (settings.productLines || []).filter(line => line.id !== row.dataset.line);
      row.remove();
    });
    dialog.querySelector('#saveSettings').onclick = () => {
      settings.dailyHours = Math.min(24, Math.max(0.5, Number(dialog.querySelector('#setDailyHours').value) || 8));
      settings.todayManualUsed = Math.max(0, Number(dialog.querySelector('#setManualUsed').value) || 0);
      settings.productLines.forEach(line => {
        const row = dialog.querySelector(`[data-line="${CSS.escape(line.id)}"]`);
        if (!row) return;
        line.name = row.querySelector('input:not([type=checkbox])').value.trim() || line.name;
        line.active = row.querySelector('input[type=checkbox]').checked;
        line.updatedAt = new Date().toISOString();
      });
      years.forEach(year => {
        const holidaysField = dialog.querySelector('#hol-' + year);
        const makeupField = dialog.querySelector('#mk-' + year);
        const split = value => String(value || '').split(/[\s,，、]+/).map(item => item.trim()).filter(item => /^\d{4}-\d{2}-\d{2}$/.test(item));
        settings.holidays[year] = {...settings.holidays[year], holidays: split(holidaysField.value), makeup: split(makeupField.value)};
      });
      dialog.remove();
      commit();
      toast('设置已保存并重新排期');
    };
  }

  /* ---------------------------------------------------------------- 对外 */
  /* ---------------------------------------------------------------- AI 提效：写入桥
     AI 助手页不在事项页上，所以这里自己保证数据已加载、写完立即落盘。 */
  async function aiEnsure() {
    if (!plan.data) await preload();
    return plan.data;
  }

  function aiDemandList() {
    if (!plan.data) return [];
    return plan.data.demands.map(item => ({id: item.id, title: item.title, status: item.status}));
  }

  async function aiSaveDemand(input = {}) {
    const data = await aiEnsure();
    if (!data) return null;
    const now = new Date().toISOString();
    const priority = ['high', 'medium', 'low'].includes(input.priority) ? input.priority : 'medium';
    const existing = input.id ? data.demands.find(item => item.id === input.id) : null;
    if (existing) {
      if (String(input.title || '').trim()) existing.title = String(input.title).trim().slice(0, 120);
      for (const [field, value] of [['problem', input.problem], ['outcome', input.outcome], ['description', input.description]]) {
        if (typeof value === 'string' && value.trim()) existing[field] = value;
      }
      if (typeof input.acceptance === 'string' && input.acceptance.trim()) existing.acceptanceCriteria = input.acceptance;
      existing.priority = priority;
      existing.updatedAt = now;
      D.reschedule(data, base());
      await saveNow();
      if (plan.onScreen && plan.host) render();
      renderSidebarNav();
      return {id: existing.id, title: existing.title};
    }
    const demand = {
      id: uid('d'),
      title: String(input.title || '').trim().slice(0, 120) || '未命名需求',
      productLineId: (data.settings.productLines || [])[0]?.id || '',
      source: String(input.source || 'AI 助手').slice(0, 60),
      status: 'inbox',
      priority,
      problem: String(input.problem || ''),
      outcome: String(input.outcome || ''),
      description: String(input.description || ''),
      acceptanceCriteria: String(input.acceptance || ''),
      targetVersion: '',
      plannedStart: null,
      plannedFinish: null,
      taskIds: [],
      createdAt: now,
      updatedAt: now,
      completedAt: null
    };
    data.demands.unshift(demand);
    // 新需求默认给一段期望窗口，甘特图上能直接看到；用户随时可以拖
    demand.plannedStart = null;
    D.reschedule(data, base());
    await saveNow();
    if (plan.onScreen && plan.host) render();
    renderSidebarNav();
    return {id: demand.id, title: demand.title};
  }

  async function aiAddTask(input = {}) {
    const data = await aiEnsure();
    if (!data) return null;
    const now = new Date().toISOString();
    const hours = Math.max(0.5, Math.min(80, Number(input.hours) || 1));
    const mapped = D.quadrantToImpUrg('q2');
    const task = {
      id: uid('t'),
      title: String(input.title || '').trim().slice(0, 200) || '未命名事项',
      note: String(input.note || ''),
      priority: input.priority === 'high' ? '高' : input.priority === 'low' ? '低' : '中',
      importance: mapped.imp,
      urgency: mapped.urg,
      estimatedHours: hours,
      loggedHours: 0,
      remainingHours: hours,
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(input.due || '')) ? input.due : '',
      dueTime: '',
      plannedStart: null,
      plannedFinish: null,
      project: String(input.project || '未分类').slice(0, 40),
      status: 'todo',
      locked: false,
      demandId: String(input.demandId || ''),
      createdAt: now,
      updatedAt: now,
      completedAt: null
    };
    data.tasks.unshift(task);
    D.reschedule(data, base());
    await saveNow();
    if (plan.onScreen && plan.host) render();
    renderSidebarNav();
    return {id: task.id, title: task.title};
  }

  return {
    adopt,
    preload,
    counts: navCounts,
    flush,
    refreshNav: renderSidebarNav,
    state: plan,
    /** AI 助手页用：读现有需求、把澄清结论写进需求池、把行动项写成事项。 */
    listDemands: aiDemandList,
    saveDemandFromAI: aiSaveDemand,
    addTaskFromAI: aiAddTask,
    /** 进入事项/需求池页：由 renderer 在切页后调用。 */
    enter(host, view) {
      if (view) plan.view = view;
      if (plan.view === 'demands' && !plan.demandId && !plan.demandDraft) plan.demandEditing = false;
      if (plan.data) plan.demandView = plan.data.settings.demandView;
      plan.onScreen = true;
      host.innerHTML = '';
      const container = document.createElement('div');
      container.className = 'planner';
      host.append(container);
      plan.host = container;
      wire(container);
      if (plan.data) render();
      else preload();
    },
    /** 离开事项页：清掉挂载点，避免在其他页面上继续重画。 */
    leave() {
      plan.onScreen = false;
      plan.host = null;
      plan.editing = false;
      plan.linker = null;
      plan.composerOpen = false;
      renderSidebarNav();
    },
    setView(view) {
      plan.view = view;
      plan.editing = false;
      plan.linker = null;
      plan.composerOpen = false;
      if (view !== 'demands') { plan.demandId = ''; plan.demandDraft = null; plan.demandEditing = false; }
      if (view === 'gantt') { plan.selectedId = ''; plan.ganttScrollLeft = null; plan.ganttSuppressClick = 0; }
      if (view === 'calendar') plan.calendarCursor = new Date(base().getFullYear(), base().getMonth(), 1);
      if (plan.host) render();
      else renderSidebarNav();
    },
    /** 侧栏分类点击。 */
    setProject(project) {
      plan.filters.project = project;
      if (plan.view === 'calendar' || plan.view === 'demands') plan.view = 'all';
      if (plan.host) render();
    }
  };
}
