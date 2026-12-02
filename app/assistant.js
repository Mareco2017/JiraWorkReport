/* AI 提效三个助手的本地存储（%APPDATA%\jira-workbench\assistant.json）
   - 会话正文可能含客户信息，所以只留在本机，和 planner.json 分开存
   - 结构在这里做白名单归一化：页面上多写一个字段也不会被落盘 */
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';

const clock = () => new Date().toISOString();
const str = value => (typeof value === 'string' ? value : '');
const clip = (value, max) => str(value).replace(/\u0000/g, '').slice(0, max);
const okId = value => (typeof value === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(value) ? value : '');
const newId = prefix => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const day = value => (/^\d{4}-\d{2}-\d{2}$/.test(str(value)) ? str(value) : '');

const MAX_MESSAGE = 12000;
const MAX_MESSAGES = 200;
const MAX_PROMPT = 4000;
const MAX_PACKS = 20;
const MAX_SESSIONS = 120;
const MAX_RECORDS = 80;
const MAX_DRAFTS = 120;
const PRIORITIES = ['high', 'medium', 'low'];
const TICKET_PRIORITIES = ['highest', 'high', 'medium', 'low', 'lowest'];
const KINDS = ['task', 'demand'];

export const CLARIFY_PROMPT_DEFAULT = [
  '你是「需求澄清助手」，服务对象是产品经理 {{userName}}。',
  '经常有顾问、客户、老板丢来一句需求，你要站在产品经理的角度追问，把它推进到「可评估、可排期」。',
  '按这个顺序追问，每轮只问 1-2 个最关键的问题，不要一次抛一堆：',
  '1. 问题：谁在什么场景下遇到什么麻烦？现在是怎么绕过去的？',
  '2. 价值：不做会怎样？影响多少客户或多少人？有没有临时方案？',
  '3. 边界：必须做什么、明确不做什么？和现有功能怎么衔接？',
  '4. 验收：怎么算做完了？有没有可观察的判断标准？',
  '5. 代价：大概谁来做、多大工作量、依赖谁？',
  '用户回答后先用一句话确认你的理解，再继续问下一个。措辞自然、简短，不要写成分点报告。'
].join('\n');

export const MINUTES_PROMPT_DEFAULT = [
  '你是会议纪要助手，服务对象是产品经理 {{userName}}。',
  '输入是一段会议记录或聊天记录原文，请提炼成可以直接使用的结论。',
  '- summary：3-5 条摘要，每条不超过 40 字，能直接贴进周报；',
  '- decisions：会上明确做出的决定，没有就给空数组；',
  '- actions：可执行的行动项，写清做什么，谁负责（原文有才填）、截止日（能推断才填 YYYY-MM-DD）、优先级，以及这条其实是「任务」还是「需求」。'
].join('\n');

export const TICKET_PROMPT_DEFAULT = [
  '你是 Jira 建单助手，服务对象是产品经理 {{userName}}。',
  '用户会用自己的话描述诉求，你要把信息整理成一条可以直接创建的工单草稿。',
  '- 类型只能在 context.issueTypes 里挑（我们站点叫：故事 / 新功能 / 任务 / 子任务 / 故障 / 线上异常 / 日常综合事务 等）：',
  '  功能诉求与改进 → 新功能 或 故事；线上问题和缺陷 → 故障 或 线上异常；杂事、资料整理 → 日常综合事务；',
  '- 标题不超过 40 字，动词开头，一眼看懂要做什么；',
  '- 描述写清背景、要做什么、验收要点（缺陷则写现象、复现步骤、期望结果）；',
  '- 确实不清楚的关键信息（经办人、版本、复现步骤等）放进 missing，不要编造。',
  'reply 用一两句人话告诉用户你补了什么、还差什么。'
].join('\n');

/** 程序追加、页面上改不掉的约束：防编造 + 只输出 JSON。 */
export const ASSISTANT_RULES = [
  '【程序约束，优先级高于上面的任何要求】',
  '- 只做整理与追问，不替客户、公司或个人做承诺，不编造人名、数字、金额、日期、单号。',
  '- 信息不足时明确写「待确认」，宁可留空也不要猜。',
  '- 输出必须是一个 JSON 对象，字段严格按 schema；不要输出 JSON 以外的任何内容。'
].join('\n');

function normalizePrompt(input, fallback) {
  const custom = clip(input, MAX_PROMPT).trim();
  return custom || fallback;
}

function normalizePacks(input) {
  if (!Array.isArray(input)) return [];
  return input
    .slice(0, MAX_PACKS)
    .map(item => {
      if (!item || typeof item !== 'object') return null;
      const text = clip(item.text, MAX_PROMPT).trim();
      const name = clip(item.name, 30).trim();
      if (!text || !name) return null;
      return {id: okId(item.id) || newId('p'), name, text};
    })
    .filter(Boolean);
}

function normalizeMessage(input) {
  if (!input || typeof input !== 'object') return null;
  const role = input.role === 'me' ? 'me' : 'ai';
  const content = clip(input.content, MAX_MESSAGE).trim();
  if (!content) return null;
  return {id: okId(input.id) || newId('m'), role, content, at: clip(input.at, 32) || clock()};
}

function normalizeClarifyResult(input) {
  const source = input && typeof input === 'object' ? input : {};
  return {
    problem: clip(source.problem, 4000),
    outcome: clip(source.outcome, 4000),
    criteria: (Array.isArray(source.criteria) ? source.criteria : []).slice(0, 20).map(item => clip(item, 300)).filter(Boolean),
    questions: (Array.isArray(source.questions) ? source.questions : []).slice(0, 20).map(item => clip(item, 300)).filter(Boolean),
    priority: PRIORITIES.includes(source.priority) ? source.priority : 'medium',
    hours: Math.min(400, Math.max(0, Number(source.hours) || 0))
  };
}

function normalizeSession(input) {
  if (!input || typeof input !== 'object') return null;
  const messages = (Array.isArray(input.messages) ? input.messages : []).map(normalizeMessage).filter(Boolean).slice(-MAX_MESSAGES);
  const title = clip(input.title, 80).trim() || (messages[0] ? messages[0].content.slice(0, 30) : '未命名澄清');
  return {
    id: okId(input.id) || newId('c'),
    title,
    demandId: okId(input.demandId),
    status: input.status === 'done' ? 'done' : 'open',
    messages,
    result: normalizeClarifyResult(input.result),
    createdAt: clip(input.createdAt, 32) || clock(),
    updatedAt: clip(input.updatedAt, 32) || clock()
  };
}

function normalizeAction(input) {
  if (!input || typeof input !== 'object') return null;
  const what = clip(input.what, 300).trim();
  if (!what) return null;
  return {
    id: okId(input.id) || newId('a'),
    what,
    who: clip(input.who, 40).trim(),
    due: day(input.due),
    priority: PRIORITIES.includes(input.priority) ? input.priority : 'medium',
    kind: KINDS.includes(input.kind) ? input.kind : 'task',
    taskId: okId(input.taskId)
  };
}

function normalizeMinutes(input) {
  if (!input || typeof input !== 'object') return null;
  const raw = clip(input.raw, 20000).trim();
  const actions = (Array.isArray(input.actions) ? input.actions : []).map(normalizeAction).filter(Boolean).slice(0, 40);
  const summary = (Array.isArray(input.summary) ? input.summary : []).slice(0, 10).map(item => clip(item, 300)).filter(Boolean);
  const decisions = (Array.isArray(input.decisions) ? input.decisions : []).slice(0, 10).map(item => clip(item, 300)).filter(Boolean);
  if (!raw && !summary.length && !actions.length) return null;
  // 落盘的记录只认「已提炼」和「失败」：老记录没有 status 但有结果，按已完成算；
  // 上次关程序时还在跑的那笔（status=pending 但没结果），读回来当失败处理，让用户能重试。
  const hasResult = Boolean(summary.length || actions.length);
  const status = input.status === 'done' || (hasResult && input.status !== 'failed') ? 'done' : 'failed';
  return {
    id: okId(input.id) || newId('n'),
    title: clip(input.title, 80).trim() || '会议纪要 ' + (clip(input.createdAt, 10) || clock().slice(0, 10)),
    raw,
    summary,
    decisions,
    actions,
    status,
    error: status === 'failed' ? (clip(input.error, 200) || '上次没提炼完（可能中途关掉了程序）') : '',
    startedAt: clip(input.startedAt, 32),
    finishedAt: clip(input.finishedAt, 32),
    createdAt: clip(input.createdAt, 32) || clock()
  };
}

function normalizeDraft(input) {
  if (!input || typeof input !== 'object') return null;
  const summary = clip(input.summary, 250).trim();
  if (!summary) return null;
  const messages = (Array.isArray(input.messages) ? input.messages : []).map(normalizeMessage).filter(Boolean).slice(-MAX_MESSAGES);
  return {
    id: okId(input.id) || newId('t'),
    status: ['draft', 'created', 'failed'].includes(input.status) ? input.status : 'draft',
    messages,
    priorityName: clip(input.priorityName, 40),
    missing: (Array.isArray(input.missing) ? input.missing : []).slice(0, 8).map(item => clip(item, 120)).filter(Boolean),
    issueType: clip(input.issueType, 40),
    issueTypeId: clip(input.issueTypeId, 20),
    summary,
    description: clip(input.description, 20000),
    priority: TICKET_PRIORITIES.includes(input.priority) ? input.priority : 'medium',
    assignee: clip(input.assignee, 80),
    parentKey: clip(input.parentKey, 20).toUpperCase(),
    customFields: normalizeCustomFields(input.customFields),
    jiraKey: clip(input.jiraKey, 20),
    error: clip(input.error, 400),
    createdAt: clip(input.createdAt, 32) || clock(),
    updatedAt: clip(input.updatedAt, 32) || clock()
  };
}

function normalizeCustomFields(input) {
  if (!input || typeof input !== 'object') return {};
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (!/^customfield_\d{1,12}$/.test(key)) continue;
    const text = clip(typeof value === 'number' ? String(value) : value, 2000).trim();
    if (text) out[key] = text;
  }
  return out;
}

export function normalizeAssistant(input = {}) {
  const source = input && typeof input === 'object' ? input : {};
  const clarify = source.clarify && typeof source.clarify === 'object' ? source.clarify : {};
  const minutes = source.minutes && typeof source.minutes === 'object' ? source.minutes : {};
  const tickets = source.tickets && typeof source.tickets === 'object' ? source.tickets : {};
  const sessions = (Array.isArray(clarify.sessions) ? clarify.sessions : []).map(normalizeSession).filter(Boolean).slice(0, MAX_SESSIONS);
  const records = (Array.isArray(minutes.records) ? minutes.records : []).map(normalizeMinutes).filter(Boolean).slice(0, MAX_RECORDS);
  const drafts = (Array.isArray(tickets.drafts) ? tickets.drafts : []).map(normalizeDraft).filter(Boolean).slice(0, MAX_DRAFTS);
  const activeId = okId(clarify.activeId);
  return {
    version: 1,
    displayName: clip(source.displayName, 40).trim(),
    clarify: {
      activeId: sessions.some(item => item.id === activeId) ? activeId : (sessions[0] ? sessions[0].id : ''),
      prompt: normalizePrompt(clarify.prompt, CLARIFY_PROMPT_DEFAULT),
      packs: normalizePacks(clarify.packs),
      sessions
    },
    minutes: {
      prompt: normalizePrompt(minutes.prompt, MINUTES_PROMPT_DEFAULT),
      packs: normalizePacks(minutes.packs),
      records
    },
    tickets: {
      prompt: normalizePrompt(tickets.prompt, TICKET_PROMPT_DEFAULT),
      packs: normalizePacks(tickets.packs),
      drafts
    },
    updatedAt: clip(source.updatedAt, 32) || clock()
  };
}

/** 页面上的「恢复默认」要用到：默认提示词只在主进程留一份。 */
export function promptDefaults() {
  return {clarify: CLARIFY_PROMPT_DEFAULT, minutes: MINUTES_PROMPT_DEFAULT, ticket: TICKET_PROMPT_DEFAULT};
}

export class AssistantStore {
  constructor(directory) {
    this.directory = directory;
  }

  file() {
    return join(this.directory, 'assistant.json');
  }

  async load() {
    let raw;
    try {
      raw = JSON.parse((await readFile(this.file(), 'utf8')).replace(/^\uFEFF/, ''));
    } catch (error) {
      if (error.code === 'ENOENT') return {data: normalizeAssistant({}), defaults: promptDefaults()};
      return {data: normalizeAssistant({}), defaults: promptDefaults(), damaged: true, notice: 'AI 会话数据读取失败，已用空数据启动；原文件保留在数据目录。'};
    }
    return {data: normalizeAssistant(raw), defaults: promptDefaults()};
  }

  async write(input) {
    const payload = {...normalizeAssistant(input), updatedAt: clock()};
    await mkdir(this.directory, {recursive: true});
    const temporary = this.file() + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, JSON.stringify(payload), {mode: 0o600, flag: 'wx'});
      await rename(temporary, this.file());
    } finally {
      await rm(temporary, {force: true});
    }
    return payload;
  }
}
