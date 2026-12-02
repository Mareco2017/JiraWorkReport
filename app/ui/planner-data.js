/* 个人事项与需求池的纯逻辑（移植自「序事」v9）：日程计算、自动排期、排序、筛选、计数。
   不碰 DOM，可以在 Node 里直接跑用例。 */

export const TASK_STATUSES = ['todo', 'doing', 'done', 'cancelled'];
export const DEMAND_STATUSES = [
  {id: 'inbox', label: '收集箱'},
  {id: 'evaluating', label: '评估中'},
  {id: 'scheduled', label: '已排期'},
  {id: 'done', label: '已完成'}
];
export const DEMAND_PRIORITIES = [
  {id: 'high', label: '高'},
  {id: 'medium', label: '中'},
  {id: 'low', label: '低'}
];
export const QUADRANT_LABELS = {
  q1: '重要且紧急',
  q2: '重要但不紧急',
  q3: '紧急但不重要',
  q4: '不紧急也不重要'
};

export const fmt = date => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};
export const parseD = value => {
  const [year, month, day] = String(value).split('-').map(Number);
  return new Date(year, month - 1, day);
};
export const addDays = (date, count) => {
  const next = new Date(date);
  next.setDate(next.getDate() + count);
  return next;
};
export const dayDiff = (from, to) => Math.round((parseD(to) - parseD(from)) / 86400000);
export const spanDays = (start, finish) => Math.max(1, dayDiff(start, finish || start) + 1);
export const today0 = () => {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date;
};
export const isOverdue = (task, base = today0()) =>
  Boolean(task.dueDate) && parseD(task.dueDate) < base && task.status !== 'done' && task.status !== 'cancelled';

export function yearEntry(settings, year) {
  return (settings.holidays && settings.holidays[year]) || null;
}

/** 工作日口径：内置节假日 + 调休补班；默认周一到周五。 */
export function isWorkday(date, settings) {
  const ymd = fmt(date);
  const entry = yearEntry(settings, date.getFullYear());
  const specialWork = (entry && entry.specialWork) || [];
  const specialRest = (entry && entry.specialRest) || [];
  const holidays = (entry && entry.holidays) || [];
  const makeup = (entry && entry.makeup) || [];
  if (specialWork.includes(ymd)) return true;
  if (specialRest.includes(ymd)) return false;
  if (makeup.includes(ymd)) return true;
  if (holidays.includes(ymd)) return false;
  const weekday = date.getDay();
  return weekday !== 0 && weekday !== 6;
}

export function dueProximity(task, base = today0()) {
  if (!task.dueDate) return {level: 1, tier: 'none', label: ''};
  const due = parseD(task.dueDate);
  due.setHours(23, 59, 59);
  const now = new Date(base.getTime() + 12 * 3600 * 1000);
  const days = (due - now) / 86400000;
  let level = 1;
  let tier = 'normal';
  let label = '';
  if (days < 0 && task.status !== 'done' && task.status !== 'cancelled') { level = 5; tier = 'overdue'; label = '逾期'; }
  else if (days >= 0 && days < 1 && task.status !== 'done') { level = 5; tier = 'todaydue'; label = '今天到期'; }
  else if (days <= 1) level = 4.5;
  else if (days <= 2) level = 4;
  else if (days <= 3) level = 3.5;
  else if (days <= 5) level = 3;
  else if (days <= 7) level = 2.5;
  else if (days <= 14) level = 2;
  else if (days <= 30) level = 1.5;
  if (tier === 'none' && task.status === 'done') tier = 'done';
  return {level, tier, label};
}

export function scoreOf(task) {
  const {level} = dueProximity(task);
  const importance = Number(task.importance) || 3;
  const urgency = Number(task.urgency) || 3;
  return importance * 0.5 + urgency * 0.3 + level * 0.2;
}

export function quadrantOf(task) {
  const importance = Number(task.importance) || 3;
  const urgency = Number(task.urgency) || 3;
  if (importance >= 4 && urgency >= 4) return 'q1';
  if (importance >= 4) return 'q2';
  if (urgency >= 4) return 'q3';
  return 'q4';
}
export const quadrantRank = task => ({q1: 1, q2: 2, q3: 3, q4: 4}[quadrantOf(task)]);
export const quadrantToImpUrg = quadrant =>
  quadrant === 'q1' ? {imp: 5, urg: 5} : quadrant === 'q2' ? {imp: 5, urg: 2} : quadrant === 'q3' ? {imp: 2, urg: 5} : {imp: 2, urg: 2};
export const quadrantPriority = quadrant => (quadrant === 'q1' ? '高' : quadrant === 'q4' ? '低' : '中');

export function sortActive(tasks, sortView = 'score') {
  const list = [...tasks];
  if (sortView === 'due') {
    list.sort((a, b) => {
      if (!a.dueDate && !b.dueDate) return a.createdAt < b.createdAt ? -1 : 1;
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.createdAt < b.createdAt ? -1 : 1;
    });
    return list;
  }
  if (sortView === 'created') {
    list.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return list;
  }
  list.sort((a, b) => {
    const rankA = quadrantRank(a);
    const rankB = quadrantRank(b);
    if (rankA !== rankB) return rankA - rankB;
    const delta = scoreOf(b) - scoreOf(a);
    if (Math.abs(delta) > 1e-9) return delta > 0 ? 1 : -1;
    return a.createdAt < b.createdAt ? 1 : -1;
  });
  return list;
}

export function cleanRelations(settings, tasks) {  const ids = new Set(tasks.map(task => task.id));
  const relations = Array.isArray(settings.manualRelations) ? settings.manualRelations : [];
  const cleaned = [];
  relations.forEach(relation => {
    if (!relation || !ids.has(relation.beforeId) || !ids.has(relation.afterId) || relation.beforeId === relation.afterId) return;
    if (cleaned.some(item => item.beforeId === relation.beforeId && item.afterId === relation.afterId)) return;
    cleaned.push({beforeId: relation.beforeId, afterId: relation.afterId, createdAt: relation.createdAt || new Date().toISOString()});
  });
  settings.manualRelations = cleaned;
  return cleaned;
}

/** 用户拖过的相对顺序最后生效：数组顺序就是操作顺序。 */
export function applyManualRelations(settings, tasks, list) {
  const ordered = sortActive(list, settings.sortView);
  cleanRelations(settings, tasks).forEach(relation => {
    let from = ordered.findIndex(task => task.id === relation.beforeId);
    if (from < 0) return;
    let target = ordered.findIndex(task => task.id === relation.afterId);
    if (target < 0 || from === target) return;
    const [moved] = ordered.splice(from, 1);
    target = ordered.findIndex(task => task.id === relation.afterId);
    ordered.splice(target, 0, moved);
  });
  return ordered;
}

export function orderedActive(settings, tasks, list) {
  return settings.sortView === 'score' ? applyManualRelations(settings, tasks, list) : sortActive(list, settings.sortView);
}

/** 拓扑排序：用来判断一组「先后关系」是否还能排出完整顺序（有环就排不全）。 */
export function relationOrder(ids, relations) {
  const baseIndex = new Map(ids.map((id, index) => [id, index]));
  const outgoing = new Map(ids.map(id => [id, []]));
  const indegree = new Map(ids.map(id => [id, 0]));
  relations.forEach(relation => {
    if (!baseIndex.has(relation.beforeId) || !baseIndex.has(relation.afterId) || relation.beforeId === relation.afterId) return;
    const edges = outgoing.get(relation.beforeId);
    if (edges.includes(relation.afterId)) return;
    edges.push(relation.afterId);
    indegree.set(relation.afterId, indegree.get(relation.afterId) + 1);
  });
  const ready = ids.filter(id => indegree.get(id) === 0);
  const result = [];
  while (ready.length) {
    ready.sort((a, b) => baseIndex.get(a) - baseIndex.get(b));
    const id = ready.shift();
    result.push(id);
    outgoing.get(id).forEach(next => {
      const value = indegree.get(next) - 1;
      indegree.set(next, value);
      if (value === 0) ready.push(next);
    });
  }
  return result;
}

/** 自动排期：锁定项先占位，其余按顺序连续填充工作日，每日上限 settings.dailyHours。 */
export function reschedule(state, base = today0()) {
  const {settings, tasks} = state;
  const active = tasks.filter(task => task.status === 'todo' || task.status === 'doing');
  const ordered = orderedActive(settings, tasks, active);
  const capacity = Number(settings.dailyHours) || 8;
  const days = [];
  const ensure = index => {
    while (days.length <= index) {
      const last = days.length ? days[days.length - 1].date : addDays(base, -1);
      let cursor = addDays(last, 1);
      while (!isWorkday(cursor, settings)) cursor = addDays(cursor, 1);
      days.push({date: cursor, ymd: fmt(cursor), remain: capacity});
    }
  };
  const indexOfDate = ymd => {
    for (let index = 0; index < days.length; index += 1) if (days[index].ymd === ymd) return index;
    return -1;
  };

  ensure(0);
  let todayUsed = Number(settings.todayManualUsed) || 0;
  active.forEach(task => { if (task.status === 'doing' && task.todayLogged) todayUsed += Number(task.todayLogged) || 0; });
  days[0].remain = Math.max(0, days[0].remain - todayUsed);

  ordered.forEach(task => {
    if (!task.locked || !Array.isArray(task.lockedSlots) || !task.lockedSlots.length) return;
    task.lockedSlots.forEach(slot => {
      let index = indexOfDate(slot.date);
      if (index < 0) { ensure(days.length); index = indexOfDate(slot.date); }
      if (index >= 0) days[index].remain = Math.max(0, days[index].remain - slot.hours);
    });
    task.plannedStart = task.lockedSlots[0].date;
    task.plannedFinish = task.lockedSlots[task.lockedSlots.length - 1].date;
    task.crossDays = task.lockedSlots.length;
    task.slots = task.lockedSlots.map(slot => ({...slot}));
  });

  ordered.forEach(task => {
    if (task.locked) return;
    let need = task.status === 'doing' ? Number(task.remainingHours) || 0 : Number(task.estimatedHours) || 0;
    if (need <= 0) {
      task.plannedStart = null;
      task.plannedFinish = null;
      task.slots = [];
      task.crossDays = 0;
      return;
    }
    const slots = [];
    let first = null;
    let last = null;
    let index = 0;
    while (need > 0) {
      ensure(index);
      if (days[index].remain > 0) {
        const take = Math.min(need, days[index].remain);
        slots.push({date: days[index].ymd, hours: take});
        days[index].remain -= take;
        need -= take;
        first = first || days[index].ymd;
        last = days[index].ymd;
      }
      index += 1;
      if (index > 3000) break;
    }
    task.slots = slots;
    task.plannedStart = first;
    task.plannedFinish = last;
    task.crossDays = slots.length;
  });

  tasks.forEach(task => {
    if (task.plannedFinish && task.dueDate && parseD(task.plannedFinish) > parseD(task.dueDate) && task.status !== 'done' && task.status !== 'cancelled') {
      task.delay = Math.round((parseD(task.plannedFinish) - parseD(task.dueDate)) / 86400000);
    } else task.delay = 0;
  });
  return state;
}

export function dateMatchesTask(task, from, to) {
  if (!from && !to) return true;
  const dates = [task.dueDate, task.plannedStart, task.plannedFinish].filter(Boolean).sort();
  if (!dates.length) return false;
  return (!from || dates[dates.length - 1] >= from) && (!to || dates[0] <= to);
}

export const isTodayTask = (task, base = today0()) => {
  if (task.status === 'done' || task.status === 'cancelled') return false;
  if (isOverdue(task, base)) return true;
  const ymd = fmt(base);
  if (task.dueDate === ymd) return true;
  if (task.plannedStart && task.plannedFinish) {
    const start = parseD(task.plannedStart);
    const end = parseD(task.plannedFinish);
    return start <= base && base <= end;
  }
  return false;
};

export function viewTasks(state, view, filters = {}, base = today0()) {
  const {tasks, settings} = state;
  const search = String(filters.search || '').trim().toLowerCase();
  let list = tasks.slice();
  if (view === 'completed') list = list.filter(task => task.status === 'done');
  else if (view === 'all') list = list.slice();
  else if (view === 'overdue') list = list.filter(task => isOverdue(task, base));
  else if (view === 'doing') list = list.filter(task => task.status === 'doing');
  else if (view === 'todo') list = list.filter(task => task.status === 'todo');
  else if (view === 'today') list = list.filter(task => isTodayTask(task, base));
  if (filters.project) list = list.filter(task => (task.project || '未分类') === filters.project);
  if (search) list = list.filter(task => (task.title + ' ' + cleanText(task.note)).toLowerCase().includes(search));
  if (filters.from || filters.to) list = list.filter(task => dateMatchesTask(task, filters.from, filters.to));
  if (view === 'completed') return list.sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''));
  if (view === 'overdue') return list.sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1));
  const active = list.filter(task => task.status === 'todo' || task.status === 'doing');
  // 已完成/已取消的排在后面，按完成时间倒序，方便在「全部」里回看做过什么。
  const others = list
    .filter(task => !(task.status === 'todo' || task.status === 'doing'))
    .sort((a, b) => String(b.completedAt || b.updatedAt || '').localeCompare(String(a.completedAt || a.updatedAt || '')));
  return orderedActive(settings, tasks, active).concat(others);
}

/** 备注是富文本 HTML；导出/搜索时取纯文字。 */
export function cleanText(html) {
  return String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 只保留排版与图片：去掉脚本、事件属性、外部链接。 */
// 判断一张 data:image 图片是不是「能真的显示出来」：坏图、1×1 占位图都不算。
function isRenderableImage(src) {
  const matched = /^data:image\/(png|gif);base64,(.+)$/i.exec(src);
  if (!matched) return /^data:image\//i.test(src); // 其它格式（jpeg/webp）交给浏览器，不动
  let head = '';
  try {
    head = atob(matched[2].slice(0, 72));
  } catch {
    return false; // base64 都不完整，肯定是坏图
  }
  const byte = index => head.charCodeAt(index) & 0xff;
  const type = matched[1].toLowerCase();
  if (type === 'gif') {
    if (head.length < 10) return false;
    return (byte(6) | (byte(7) << 8)) > 2 || (byte(8) | (byte(9) << 8)) > 2;
  }
  if (head.length < 24) return false;
  const width = (byte(16) << 24) | (byte(17) << 16) | (byte(18) << 8) | byte(19);
  const height = (byte(20) << 24) | (byte(21) << 16) | (byte(22) << 8) | byte(23);
  return width > 2 || height > 2;
}

export function sanitizeNote(html) {
  const source = String(html || '');
  if (!source) return '';
  const template = document.createElement('template');
  template.innerHTML = source;
  const allowed = new Set(['P', 'DIV', 'BR', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'H1', 'H2', 'H3', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'A', 'IMG', 'CODE', 'PRE', 'HR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH']);
  const walk = node => {
    [...node.children].forEach(child => {
      if (!allowed.has(child.tagName)) {
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META'].includes(child.tagName)) { child.remove(); return; }
        child.replaceWith(...child.childNodes);
        return;
      }
      [...child.attributes].forEach(attribute => {
        const name = attribute.name.toLowerCase();
        const value = String(attribute.value || '');
        const keep = name === 'class' && /^(rt-|note-)/.test(value) || (child.tagName === 'IMG' && name === 'src' && /^data:image\//.test(value)) || (child.tagName === 'IMG' && (name === 'alt' || name === 'width' || name === 'height')) || (child.tagName === 'A' && name === 'href' && /^https?:/i.test(value));
        if (!keep) child.removeAttribute(attribute.name);
      });
      if (child.tagName === 'A') { child.setAttribute('target', '_blank'); child.setAttribute('rel', 'noopener noreferrer'); }
      // 图片只留真正能显示的：外链、空 src、坏图，以及编辑器塞的 1×1 占位图都会显示成碎图图标。
      if (child.tagName === 'IMG' && !isRenderableImage(child.getAttribute('src') || '')) { child.remove(); return; }
      walk(child);
    });
  };
  walk(template.content);
  return template.innerHTML;
}

export function calendarEntries(task) {
  const entries = {};
  (Array.isArray(task.slots) ? task.slots : []).forEach(slot => {
    if (!slot || !slot.date) return;
    entries[slot.date] = entries[slot.date] || {hours: 0, due: false};
    entries[slot.date].hours += Number(slot.hours) || 0;
  });
  if (task.dueDate) {
    entries[task.dueDate] = entries[task.dueDate] || {hours: 0, due: false};
    entries[task.dueDate].due = true;
  }
  return entries;
}

export function counts(state, base = today0()) {
  const {tasks, demands} = state;
  const active = tasks.filter(task => task.status === 'todo' || task.status === 'doing');
  return {
    all: active.length,
    today: tasks.filter(task => isTodayTask(task, base)).length,
    completed: tasks.filter(task => task.status === 'done').length,
    doing: tasks.filter(task => task.status === 'doing').length,
    todo: tasks.filter(task => task.status === 'todo').length,
    overdue: tasks.filter(task => isOverdue(task, base)).length,
    calendar: active.length,
    demands: demands.filter(demand => demand.status !== 'done').length
  };
}

export function projectsOf(tasks) {
  return [...new Set(tasks.map(task => task.project || '未分类'))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function workloadOf(state, base = today0()) {
  const capacity = Number(state.settings.dailyHours) || 8;
  const ymd = fmt(base);
  let planned = 0;
  state.tasks.forEach(task => {
    if (task.status !== 'todo' && task.status !== 'doing') return;
    if (!Array.isArray(task.slots)) return;
    task.slots.filter(slot => slot.date === ymd).forEach(slot => { planned += Number(slot.hours) || 0; });
  });
  return {planned: Math.round(planned * 100) / 100, capacity, over: planned > capacity};
}

export const demandStatusLabel = id => (DEMAND_STATUSES.find(item => item.id === id) || DEMAND_STATUSES[0]).label;
export const demandPriorityLabel = id => (DEMAND_PRIORITIES.find(item => item.id === id) || DEMAND_PRIORITIES[1]).label;
export const demandPriorityClass = id => (id === 'high' ? 'p-high' : id === 'low' ? 'p-low' : 'p-mid');

export function visibleDemands(state, filters = {}) {
  const search = String(filters.search || '').trim().toLowerCase();
  let list = state.demands.slice();
  if (filters.product) list = list.filter(demand => demand.productLineId === filters.product);
  if (filters.status) list = list.filter(demand => demand.status === filters.status);
  if (filters.priority) list = list.filter(demand => demand.priority === filters.priority);
  if (search) {
    list = list.filter(demand => [demand.title, demand.source, demand.problem, demand.outcome, demand.description, cleanText(demand.acceptanceCriteria), demand.targetVersion].join(' ').toLowerCase().includes(search));
  }
  const order = Array.isArray(state.settings.demandOrder) ? state.settings.demandOrder : [];
  const rank = id => {
    const index = order.indexOf(id);
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  };
  const sortMode = filters.sort || 'manual';
  if (sortMode === 'priority') {
    const weight = {high: 0, medium: 1, low: 2};
    list.sort((a, b) => (weight[a.priority] ?? 1) - (weight[b.priority] ?? 1) || rank(a.id) - rank(b.id));
  } else if (sortMode === 'updated') {
    list.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  } else if (sortMode !== 'manual') {
    list.sort((a, b) => rank(a.id) - rank(b.id));
  } else {
    list.sort((a, b) => rank(a.id) - rank(b.id));
  }
  return list;
}

export const productName = (state, id) => {
  const item = (state.settings.productLines || []).find(line => line.id === id);
  return item ? item.name : '未设置产品线';
};

/* ------------------------------------------------------------------ 需求甘特 */

/** 一个需求在甘特上的事实：子事项实际跨度、期望窗口、进度、超出窗口的子事项。 */
export function demandSchedule(state, demand) {
  const ids = Array.isArray(demand && demand.taskIds) ? demand.taskIds : [];
  const tasks = ids.map(id => (state.tasks || []).find(task => task.id === id)).filter(Boolean);
  const starts = tasks.map(task => task.plannedStart).filter(Boolean).sort();
  const finishes = tasks.map(task => task.plannedFinish || task.plannedStart).filter(Boolean).sort();
  const windowStart = demand.plannedStart || '';
  const windowFinish = demand.plannedFinish || '';
  const overWindow = windowStart && windowFinish
    ? tasks.filter(task => {
      const start = task.plannedStart || '';
      const finish = task.plannedFinish || task.plannedStart || '';
      return (start && start < windowStart) || (finish && finish > windowFinish);
    }).map(task => task.id)
    : [];
  return {
    tasks,
    total: tasks.length,
    done: tasks.filter(task => task.status === 'done').length,
    hours: tasks.reduce((sum, task) => sum + (Number(task.estimatedHours) || 0), 0),
    start: starts[0] || '',
    finish: finishes[finishes.length - 1] || '',
    windowStart,
    windowFinish,
    overWindow
  };
}

/** 甘特行序：有子事项排期 → 只有期望窗口 → 未排期 → 已完成，同组按开始日期。 */
export function ganttRows(state, filters = {}) {
  const list = visibleDemands(state, filters);
  const rows = list.map(demand => {
    const schedule = demandSchedule(state, demand);
    let bucket = 2;
    if (demand.status === 'done') bucket = 3;
    else if (schedule.start) bucket = 0;
    else if (schedule.windowStart) bucket = 1;
    return {demand, schedule, bucket};
  });
  rows.sort((a, b) => {
    if (a.bucket !== b.bucket) return a.bucket - b.bucket;
    const aStart = a.schedule.start || a.schedule.windowStart || '';
    const bStart = b.schedule.start || b.schedule.windowStart || '';
    if (aStart && bStart && aStart !== bStart) return aStart < bStart ? -1 : 1;
    if (Boolean(aStart) !== Boolean(bStart)) return aStart ? -1 : 1;
    return String(a.demand.title).localeCompare(String(b.demand.title), 'zh-Hans-CN');
  });
  return rows;
}

/** 时间轴范围：覆盖所有条并保底今天，前后留白，起点对齐到周一。 */
export function ganttRange(rows, base = today0(), pad = 7) {
  const dates = [fmt(base)];
  rows.forEach(row => {
    const {schedule} = row;
    [schedule.start, schedule.finish, schedule.windowStart, schedule.windowFinish].forEach(value => { if (value) dates.push(value); });
  });
  const sorted = dates.slice().sort();
  const from = addDays(parseD(sorted[0]), -pad);
  const to = addDays(parseD(sorted[sorted.length - 1]), pad);
  const offset = (from.getDay() + 6) % 7;
  const aligned = addDays(from, -offset);
  return {from: fmt(aligned), to: fmt(to), days: Math.round((parseD(fmt(to)) - parseD(fmt(aligned))) / 86400000) + 1};
}

/** 把锁定事项的工时按天铺到 [start, finish] 的工作日上（拖动子事项条时用）。 */
export function distributeSlots(start, finish, total, workday) {
  const hours = Math.max(0, Number(total) || 0);
  const begin = parseD(start);
  const end = parseD(finish < start ? start : finish);
  const days = [];
  for (let cursor = new Date(begin); cursor <= end; cursor = addDays(cursor, 1)) {
    if (!workday || workday(cursor)) days.push(fmt(cursor));
  }
  if (!days.length) days.push(start);
  if (!hours) return days.map(date => ({date, hours: 0}));
  const each = Math.max(0.5, Math.floor((hours / days.length) * 2) / 2);
  const slots = days.map(date => ({date, hours: each}));
  let remain = hours - each * days.length;
  let index = 0;
  while (remain > 0.24 && index < 200) {
    slots[index % slots.length].hours += 0.5;
    remain -= 0.5;
    index += 1;
  }
  return slots;
}
