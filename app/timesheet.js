/**
 * 工时表（月度网格）：把工时记录摊成「工单 × 日期」的二维表，
 * 参考 Tempo 的 User Timesheet。纯函数，主进程与渲染进程共用，便于离线校验。
 */

export const REQUIRED_PER_DAY = 7.5;

/** 某个月的日期骨架：每天带星期与所属周序号（周一为每周第一天）。 */
export function monthRange(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) throw new Error('请选择有效月份');
  const [year, mm] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  const days = [];
  for (let date = 1; date <= daysInMonth; date += 1) {
    const day = month + '-' + String(date).padStart(2, '0');
    const weekday = (new Date(day + 'T12:00:00').getDay() + 6) % 7; // 0 = 周一
    days.push({day, date, weekday, weekend: weekday >= 5});
  }
  // 跨月的那一周也要连起来算：按周一归组，所以第一周的起始可能落在上个月。
  const firstOffset = days[0].weekday;
  let weekIndex = -1;
  let lastKey = '';
  for (const item of days) {
    const weekKey = String(Math.floor((item.date + firstOffset - 1) / 7));
    if (weekKey !== lastKey) { weekIndex += 1; lastKey = weekKey; }
    item.week = weekIndex;
  }
  return {
    month,
    from: month + '-01',
    to: month + '-' + String(daysInMonth).padStart(2, '0'),
    days
  };
}

export function shiftMonth(month, delta) {
  const [year, mm] = month.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, mm - 1 + delta, 1));
  return shifted.getUTCFullYear() + '-' + String(shifted.getUTCMonth() + 1).padStart(2, '0');
}

const round = value => Math.round(Number(value || 0) * 100) / 100;

/**
 * 生成网格。
 * @param records 工时记录：{key, day, hours, comment}，key 是工单号或月度子任务名
 * @param meta 工单信息：{key: {summary, parent, type}}
 */
export function buildGrid({records = [], meta = {}, month, today = '', requiredPerDay = REQUIRED_PER_DAY} = {}) {
  const range = monthRange(month);
  const inMonth = new Set(range.days.map(item => item.day));
  const rows = new Map();
  const dailyTotals = Object.fromEntries(range.days.map(item => [item.day, 0]));
  let count = 0;

  for (const record of records) {
    const day = String(record.day || '');
    if (!inMonth.has(day)) continue;
    const hours = Number(record.hours || 0);
    if (!(hours > 0)) continue;
    const key = String(record.key || '').trim() || '未关联工单';
    const info = meta[key] || {};
    const row = rows.get(key) || {key, title: info.summary || record.title || key, parent: info.parent || '', total: 0, hours: {}, lines: {}};
    row.hours[day] = round((row.hours[day] || 0) + hours);
    row.total = round(row.total + hours);
    // 每个格子保留明细，点开能看到这一格由哪几条工时组成。
    (row.lines[day] || (row.lines[day] = [])).push({
      id: String(record.id || ''),
      key,
      day,
      hours,
      comment: String(record.comment || ''),
      type: info.type || ''
    });
    rows.set(key, row);
    dailyTotals[day] = round(dailyTotals[day] + hours);
    count += 1;
  }

  const list = [...rows.values()].sort((left, right) => {
    // 工单号按数字升序在前，没有工单号的（未关联）固定排在最后。
    const leftKey = /^[A-Z][A-Z0-9_]*-\d+$/.test(left.key), rightKey = /^[A-Z][A-Z0-9_]*-\d+$/.test(right.key);
    if (leftKey !== rightKey) return leftKey ? -1 : 1;
    return left.key.localeCompare(right.key, 'zh-CN', {numeric: true});
  });
  const weeks = [];
  for (const item of range.days) {
    const bucket = weeks[item.week] || (weeks[item.week] = {index: item.week, from: item.day, to: item.day, hours: 0, workdays: 0});
    bucket.to = item.day;
    bucket.hours = round(bucket.hours + (dailyTotals[item.day] || 0));
    if (!item.weekend) bucket.workdays += 1;
  }

  const workdays = range.days.filter(item => !item.weekend).length;
  const monthTotal = round(Object.values(dailyTotals).reduce((sum, value) => sum + value, 0));
  const todayWeek = today ? range.days.find(item => item.day === today)?.week : undefined;
  const currentWeek = todayWeek === undefined
    ? (weeks.find(item => today && item.from <= today && item.to >= today) || null)
    : weeks[todayWeek] || null;

  return {
    ...range,
    rows: list,
    dailyTotals,
    weeks,
    today,
    totals: {
      month: monthTotal,
      week: currentWeek ? currentWeek.hours : 0,
      count,
      loggedDays: range.days.filter(item => dailyTotals[item.day] > 0).length
    },
    reference: {
      perDay: requiredPerDay,
      workdays,
      monthTarget: round(workdays * requiredPerDay),
      // 到今天为止应该填多少：只算本月已过去的工作日。
      toDate: round(range.days.filter(item => !item.weekend && today && item.day <= today).length * requiredPerDay)
    }
  };
}

/** 表头用：每天只显示两位日期，今天与周末单独标记。 */
export function dayLabel(item, today) {
  return item.date + (item.day === today ? '' : '');
}

/** 某个格子（工单 × 日期）的工时明细，按时间先后排。 */
export function cellLines(grid, key, day) {
  const row = grid?.rows?.find(item => item.key === key);
  const lines = row?.lines?.[day] || [];
  return [...lines].sort((left, right) => left.hours - right.hours || left.comment.localeCompare(right.comment, 'zh-CN'));
}

/** 某一天所有工单的工时明细，用于点「每日工时合计」时看整天。 */
export function dayLines(grid, day) {
  const lines = [];
  for (const row of grid?.rows || []) {
    for (const line of row.lines?.[day] || []) lines.push(line);
  }
  return lines.sort((left, right) => String(left.key).localeCompare(String(right.key), 'zh-CN', {numeric: true}));
}
