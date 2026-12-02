import {mkdir, readFile, writeFile, rename, rm, copyFile, access} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';

/* 个人事项与需求池（移植自「序事」v9）。数据与 JIRA 无关：不随账号/站点变化，单独一个文件存。 */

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

/* 内置法定节假日（国务院办公厅已公布安排）：holidays=放假，makeup=调休补班。 */
export const DEFAULT_HOLIDAYS = {
  '2025': {
    holidays: ['2025-01-01', '2025-01-28', '2025-01-29', '2025-01-30', '2025-01-31', '2025-02-01', '2025-02-02', '2025-02-03', '2025-02-04', '2025-04-04', '2025-04-05', '2025-04-06', '2025-05-01', '2025-05-02', '2025-05-03', '2025-05-04', '2025-05-05', '2025-05-31', '2025-06-01', '2025-06-02', '2025-10-01', '2025-10-02', '2025-10-03', '2025-10-04', '2025-10-05', '2025-10-06', '2025-10-07', '2025-10-08'],
    makeup: ['2025-01-26', '2025-02-08', '2025-04-27', '2025-09-28', '2025-10-11']
  },
  '2026': {
    holidays: ['2026-01-01', '2026-01-02', '2026-01-03', '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23', '2026-04-04', '2026-04-05', '2026-04-06', '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05', '2026-06-19', '2026-06-20', '2026-06-21', '2026-09-25', '2026-09-26', '2026-09-27', '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07'],
    makeup: ['2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10']
  }
};

const BACKUP_KEEP = 7;

const text = value => (typeof value === 'string' ? value : value == null ? '' : String(value));
const clock = () => new Date().toISOString();
const finite = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const clampNumber = (value, fallback, min, max) => {
  const number = finite(value, fallback);
  return Math.min(max, Math.max(min, number));
};
const dayText = value => (/^\d{4}-\d{2}-\d{2}$/.test(text(value)) ? text(value) : '');
const dayList = value => (Array.isArray(value) ? value.map(dayText).filter(Boolean) : []);
const asId = value => text(value).trim();

/** 单个事项：字段与「序事」保持一致，未知字段（slots、lockedSlots、crossDays、_delay）原样保留。 */
function normalizeTask(input, index) {
  if (!input || typeof input !== 'object') return null;
  const title = text(input.title).trim();
  if (!title) return null;
  const status = TASK_STATUSES.includes(input.status) ? input.status : 'todo';
  const estimated = Math.max(0, finite(input.estimatedHours, 0));
  const task = {
    id: asId(input.id) || 't' + Date.now().toString(36) + index,
    title,
    note: text(input.note),
    priority: ['高', '中', '低'].includes(input.priority) ? input.priority : '中',
    importance: clampNumber(input.importance, 3, 1, 5),
    urgency: clampNumber(input.urgency, 3, 1, 5),
    estimatedHours: estimated,
    loggedHours: Math.max(0, finite(input.loggedHours, 0)),
    remainingHours: Math.max(0, finite(input.remainingHours, estimated)),
    dueDate: dayText(input.dueDate),
    dueTime: text(input.dueTime),
    plannedStart: dayText(input.plannedStart) || null,
    plannedFinish: dayText(input.plannedFinish) || null,
    project: text(input.project).trim() || '未分类',
    status,
    locked: Boolean(input.locked),
    createdAt: text(input.createdAt) || clock(),
    updatedAt: text(input.updatedAt) || clock(),
    completedAt: status === 'done' ? text(input.completedAt) || dayText(input.updatedAt) || clock() : null,
    demandId: asId(input.demandId) || ''
  };
  if (Array.isArray(input.slots)) task.slots = input.slots.filter(slot => slot && dayText(slot.date)).map(slot => ({date: dayText(slot.date), hours: Math.max(0, finite(slot.hours, 0))}));
  if (Array.isArray(input.lockedSlots)) task.lockedSlots = input.lockedSlots.filter(slot => slot && dayText(slot.date)).map(slot => ({date: dayText(slot.date), hours: Math.max(0, finite(slot.hours, 0))}));
  if (Number.isFinite(Number(input.crossDays))) task.crossDays = Math.max(0, Math.trunc(Number(input.crossDays)));
  return task;
}

function normalizeDemand(input, index) {
  if (!input || typeof input !== 'object') return null;
  const title = text(input.title).trim();
  if (!title) return null;
  const status = DEMAND_STATUSES.some(item => item.id === input.status) ? input.status : 'inbox';
  const priority = DEMAND_PRIORITIES.some(item => item.id === input.priority) ? input.priority : 'medium';
  return {
    id: asId(input.id) || 'd' + Date.now().toString(36) + index,
    title,
    productLineId: asId(input.productLineId),
    source: text(input.source),
    status,
    priority,
    problem: text(input.problem),
    outcome: text(input.outcome),
    description: text(input.description),
    acceptanceCriteria: text(input.acceptanceCriteria),
    targetVersion: text(input.targetVersion),
    // 需求级的「期望窗口」：甘特图上拖出来的大概区间，跟子事项的实际排期分开存
    plannedStart: dayText(input.plannedStart),
    plannedFinish: dayText(input.plannedFinish),
    taskIds: Array.isArray(input.taskIds) ? input.taskIds.map(asId).filter(Boolean) : [],
    createdAt: text(input.createdAt) || clock(),
    updatedAt: text(input.updatedAt) || clock(),
    completedAt: status === 'done' ? text(input.completedAt) || dayText(input.updatedAt) || clock() : null
  };
}

function normalizeSettings(input) {
  const source = input && typeof input === 'object' ? input : {};
  const holidays = {};
  if (source.holidays && typeof source.holidays === 'object') {
    for (const [year, entry] of Object.entries(source.holidays)) {
      if (!/^\d{4}$/.test(year) || !entry || typeof entry !== 'object') continue;
      holidays[year] = {
        holidays: dayList(entry.holidays),
        makeup: dayList(entry.makeup),
        specialWork: dayList(entry.specialWork),
        specialRest: dayList(entry.specialRest)
      };
    }
  }
  const productLines = (Array.isArray(source.productLines) ? source.productLines : [])
    .filter(item => item && asId(item.id) && text(item.name).trim())
    .map(item => ({
      id: asId(item.id),
      name: text(item.name).trim(),
      active: item.active !== false,
      createdAt: text(item.createdAt) || clock(),
      updatedAt: text(item.updatedAt) || clock()
    }));
  return {
    dailyHours: clampNumber(source.dailyHours, 8, 0.5, 24),
    sortView: ['score', 'due', 'created'].includes(source.sortView) ? source.sortView : 'score',
    todayManualUsed: Math.max(0, finite(source.todayManualUsed, 0)),
    holidays: Object.keys(holidays).length ? holidays : JSON.parse(JSON.stringify(DEFAULT_HOLIDAYS)),
    productLines,
    demandOrder: Array.isArray(source.demandOrder) ? source.demandOrder.map(asId).filter(Boolean) : [],
    demandView: ['board', 'gantt'].includes(source.demandView) ? source.demandView : 'list',
    ganttZoom: ['week', 'month'].includes(source.ganttZoom) ? source.ganttZoom : 'day',
    manualRelations: (Array.isArray(source.manualRelations) ? source.manualRelations : [])
      .filter(item => item && asId(item.beforeId) && asId(item.afterId) && asId(item.beforeId) !== asId(item.afterId))
      .map(item => ({beforeId: asId(item.beforeId), afterId: asId(item.afterId), createdAt: text(item.createdAt) || clock()})),
    // 迁移/导入的痕迹要留在文件里，方便以后追溯数据来源
    ...(text(source.migratedFrom) ? {migratedFrom: text(source.migratedFrom)} : {}),
    ...(text(source.migratedAt) ? {migratedAt: text(source.migratedAt)} : {}),
    ...(text(source.importedAt) ? {importedAt: text(source.importedAt)} : {})
  };
}

/** 把任意来源（我们的文件 / 序事导出 / 序事 xushi-data.json）归一成同一结构。 */
export function normalizePlanner(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const inner = source.data && typeof source.data === 'object' && !Array.isArray(source.tasks) ? source.data : source;
  const tasks = (Array.isArray(inner.tasks) ? inner.tasks : []).map(normalizeTask).filter(Boolean);
  const demands = (Array.isArray(inner.demands) ? inner.demands : []).map(normalizeDemand).filter(Boolean);
  const seenTask = new Set();
  const seenDemand = new Set();
  return {
    schemaVersion: 1,
    updatedAt: text(inner.updatedAt) || text(source.updatedAt) || '',
    settings: normalizeSettings(inner.settings),
    tasks: tasks.filter(task => (seenTask.has(task.id) ? false : seenTask.add(task.id))),
    demands: demands.filter(demand => (seenDemand.has(demand.id) ? false : seenDemand.add(demand.id)))
  };
}

export class PlannerStore {
  constructor(directory) { this.directory = directory; }

  file() { return join(this.directory, 'planner.json'); }
  backupFile(index) { return join(this.directory, `planner-backup-${index}.json`); }
  /** 序事桌面版会把数据同步到这个文件，作为首次迁移的来源。 */
  static legacyFiles(env = process.env) {
    const roaming = env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    const local = env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return [join(roaming, 'XuShi', 'xushi-data.json'), join(local, 'XuShi', 'xushi-data.json')];
  }

  async readJson(file) {
    return JSON.parse(await readFile(file, 'utf8'));
  }

  async write(data) {
    const payload = {...normalizePlanner(data), updatedAt: clock()};
    await this.replace(payload);
    await this.rotate(payload);
    return payload;
  }

  async replace(payload) {
    await mkdir(dirname(this.file()), {recursive: true});
    const temporary = this.file() + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, JSON.stringify(payload, null, 2), {mode: 0o600, flag: 'wx'});
      await rename(temporary, this.file());
    } finally {
      await rm(temporary, {force: true});
    }
  }

  /** 环形备份：planner-backup-1 永远是最新一份。 */
  async rotate(payload) {
    try {
      for (let index = BACKUP_KEEP - 1; index >= 1; index -= 1) {
        try { await copyFile(this.backupFile(index), this.backupFile(index + 1)); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      await writeFile(this.backupFile(1), JSON.stringify(payload), {mode: 0o600});
    } catch { /* 备份失败不影响主流程 */ }
  }

  /**
   * 读取；文件不存在时尝试从序事迁移。返回 notice 供页面提示一次。
   */
  async load() {
    let raw;
    try { raw = await this.readJson(this.file()); }
    catch (error) {
      if (error.code !== 'ENOENT') return {data: normalizePlanner({}), damaged: true, notice: '个人事项数据读取失败，已用空数据启动；原文件保留在 userData 目录。'};
      const migrated = await this.migrate();
      if (migrated) return migrated;
      const fresh = normalizePlanner({});
      await this.write(fresh).catch(() => {});
      return {data: fresh, notice: ''};
    }
    const data = normalizePlanner(raw);
    if (!data.settings.holidays || !Object.keys(data.settings.holidays).length) data.settings = normalizeSettings(data.settings);
    return {data, notice: ''};
  }

  async migrate() {
    for (const file of PlannerStore.legacyFiles()) {
      try { await access(file); } catch { continue; }
      try {
        const raw = await this.readJson(file);
        const data = normalizePlanner(raw);
        if (!data.tasks.length && !data.demands.length) continue;
        data.settings.migratedFrom = file;
        data.settings.migratedAt = clock();
        const payload = await this.write(data);
        return {
          data: payload,
          notice: `已从「序事」迁移 ${payload.tasks.length} 个事项、${payload.demands.length} 个需求`
        };
      } catch { /* 换下一条候选来源 */ }
    }
    return null;
  }

  /** 导入一份备份（序事导出 / 我们的 planner.json），覆盖当前数据。 */
  async import(raw) {
    const data = normalizePlanner(raw);
    if (!data.tasks.length && !data.demands.length) throw Object.assign(new Error('这份文件里没有事项或需求'), {code: 'IMPORT_EMPTY'});
    data.settings.importedAt = clock();
    const payload = await this.write(data);
    return {data: payload, summary: {tasks: payload.tasks.length, demands: payload.demands.length}};
  }
}
