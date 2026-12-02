/* AI 提效：需求澄清 / 会议纪要 / 建单助手
   三页共用一套骨架：左会话（或草稿箱）+ 中对话 + 右结论卡。
   会话正文只留在本机（assistant.json），发送前仍由主进程核验模型服务去向。 */
import {emptyState} from './empty-state.js';

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]));
const rid = prefix => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const stamp = () => new Date().toISOString();
const todayText = () => new Date().toLocaleDateString('sv-SE');
const PRIORITY_LABEL = {high: '高', medium: '中', low: '低', highest: '最高', lowest: '最低'};
const PRIORITY_ORDER = ['high', 'medium', 'low'];
const TICKET_PRIORITIES = ['highest', 'high', 'medium', 'low', 'lowest'];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** AI 回复是 Markdown：只支持段落、列表、加粗、行内代码和「小标题」，先转义再加标签。 */
function markdown(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let list = '';
  const closeList = () => { if (list) { out.push('</' + list + '>'); list = ''; } };
  const inline = value => escapeHtml(value)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) { closeList(); continue; }
    const bullet = /^[-*·]\s+(.*)$/.exec(trimmed);
    const ordered = /^\d+[.)]\s+(.*)$/.exec(trimmed);
    if (bullet || ordered) {
      const tag = bullet ? 'ul' : 'ol';
      if (list !== tag) { closeList(); out.push('<' + tag + '>'); list = tag; }
      out.push('<li>' + inline((bullet || ordered)[1]) + '</li>');
      continue;
    }
    closeList();
    const heading = /^#{1,4}\s+(.*)$/.exec(trimmed);
    if (heading) { out.push('<p class="ai-h">' + inline(heading[1]) + '</p>'); continue; }
    out.push('<p>' + inline(trimmed) + '</p>');
  }
  closeList();
  return out.join('');
}

const timeText = value => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const sameDay = date.toLocaleDateString('sv-SE') === todayText();
  return sameDay
    ? date.toLocaleTimeString('zh-CN', {hour: '2-digit', minute: '2-digit'})
    : date.toLocaleDateString('zh-CN', {month: 'numeric', day: 'numeric'});
};

export function createAiAssistants({call, toast, planner, navigate}) {
  let store = null;
  let defaults = {clarify: '', minutes: '', ticket: ''};
  let host = null;
  let page = '';
  let saveTimer = null;
  let saving = null;
  let dirty = false;     // 有改动才落盘：切页/最小化时的 flush 不会把内存旧数据盖回文件
  const busy = {clarify: false, minutes: false, ticket: false};
  const runtime = {
    minutesId: '',
    minutesTimer: 0,      // 「提炼中」的秒数计时器
    dropArm: '',          // 删除确认：先点一次「删除这篇」，再点一次才真删
    draftId: '',
    demandTarget: '',
    touched: new Map(),   // sessionId -> Set(字段名)：用户手改过的结论字段，AI 不再覆盖
    picks: new Map()      // 会议记录 actionId -> 是否勾选
  };
  const jira = {state: 'idle', project: '', types: [], error: ''};

  /* ------------------------------------------------------------ 存储 */
  async function ensure() {
    if (store) return store;
    const loaded = await call('assistantLoad');
    store = loaded?.data || null;
    if (loaded?.defaults && typeof loaded.defaults === 'object') defaults = {...defaults, ...loaded.defaults};
    if (!store) throw new Error('AI 会话存储不可用');
    if (loaded.notice) toast(loaded.notice);
    return store;
  }

  function touch() {
    dirty = true;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 500);
  }

  async function flush() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!store || !dirty) return;
    dirty = false;
    saving = call('assistantSave', {data: store}).catch(error => { dirty = true; toast('AI 会话保存失败：' + error.message); });
    await saving;
    saving = null;
  }

  function userName() {
    return (store?.displayName || '').trim() || '史努比';
  }

  /* ------------------------------------------------------------ 公共片段 */
  function threadHtml(messages, thinkingText) {
    const bubbles = messages.map(message => {
      const mine = message.role === 'me';
      return `<div class="ai-msg${mine ? ' me' : ''}">
  <span class="ai-avatar" aria-hidden="true">${mine ? '我' : 'AI'}</span>
  <div class="ai-bubble${message.error ? ' is-error' : ''}">${mine ? escapeHtml(message.content).replace(/\n/g, '<br>') : markdown(message.content)}
    <div class="ai-hint" style="margin-top:4px">${timeText(message.at)}</div>
  </div>
</div>`;
    }).join('');
    const thinking = thinkingText
      ? `<div class="ai-msg"><span class="ai-avatar" aria-hidden="true">AI</span><div class="ai-bubble"><span class="ai-thinking"><i></i><i></i><i></i></span> ${escapeHtml(thinkingText)}</div></div>`
      : '';
    return bubbles + thinking;
  }

  function composerHtml(placeholder, act) {
    return `<form class="ai-composer" data-ai-form="${act}">
  <textarea placeholder="${escapeHtml(placeholder)}" aria-label="输入内容"></textarea>
  <div class="ai-composer-foot">
    <span class="ai-hint">Ctrl+Enter 发送 · 内容只存本机</span>
    <button class="plan-btn primary" type="submit">发送</button>
  </div>
</form>`;
  }

  function scrollThread(selector) {
    const thread = host?.querySelector(selector);
    if (thread) thread.scrollTop = thread.scrollHeight;
  }

  function wireComposer(selector) {
    const form = host?.querySelector(selector + ' [data-ai-form]');
    if (!form) return;
    const area = form.querySelector('textarea');
    area.addEventListener('keydown', event => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        form.requestSubmit();
      }
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      const text = area.value.trim();
      if (!text) { area.focus(); return; }
      area.value = '';
      const act = form.dataset.aiForm;
      if (act === 'clarify') sendClarify(text);
      if (act === 'ticket') sendTicket(text);
    });
  }

  async function ask(kind, messages, instruction, context) {
    const payload = {
      kind,
      instruction,
      context: context || {},
      messages: messages.slice(-14).map(({role, content}) => ({role, content: String(content).slice(0, 8000)}))
    };
    return call('aiChat', payload);
  }

  /* ------------------------------------------------------------ ① 需求澄清 */
  function clarifySessions() {
    return [...(store.clarify.sessions || [])].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  function activeSession() {
    const list = clarifySessions();
    const id = store.clarify.activeId;
    return list.find(item => item.id === id) || list[0] || null;
  }

  function newSession() {
    const now = stamp();
    const session = {
      id: rid('c'),
      title: '未命名澄清',
      demandId: '',
      status: 'open',
      messages: [{id: rid('m'), role: 'ai', content: `hello ${userName()}，今天要对哪个需求进行澄清？尽管问我哈～\n\n把顾问或客户的原话贴进来就行，我会站在产品经理的角度一条条追问。`, at: now}],
      result: {problem: '', outcome: '', criteria: [], questions: [], priority: 'medium', hours: 0},
      createdAt: now,
      updatedAt: now
    };
    store.clarify.sessions = [session, ...(store.clarify.sessions || [])].slice(0, 120);
    store.clarify.activeId = session.id;
    touch();
    return session;
  }

  async function openClarify() {
    await ensure();
    if (!activeSession()) newSession();
    host.innerHTML = `
<header class="topbar plan-topbar ai-topbar">
  <div class="top-title"><h1>需求澄清</h1><p class="plan-sub">把顾问、客户的一句需求，追问到「可评估、可排期」再进需求池</p></div>
  <div class="plan-top-actions">
    <button type="button" class="plan-btn" data-ai="clarify-prompt">助手设置</button>
    <button type="button" class="plan-btn primary" data-ai="clarify-new">＋ 新需求</button>
  </div>
</header>
<div class="ai-body">
  <aside class="ai-sessions">
    <div class="ai-sessions-head"><h3>澄清会话</h3><span class="ai-pill" id="aiClarifyCount">0</span></div>
    <div class="ai-sessions-scroll" id="aiClarifySessions"></div>
  </aside>
  <section class="ai-chat" id="aiClarifyChat"></section>
  <aside class="ai-card" id="aiClarifyCard"></aside>
</div>`;
    renderClarifySessions();
    renderClarifyChat();
    renderClarifyCard();
  }

  function renderClarifySessions() {
    const wrap = host?.querySelector('#aiClarifySessions');
    const count = host?.querySelector('#aiClarifyCount');
    if (!wrap) return;
    const sessions = clarifySessions();
    if (count) count.textContent = String(sessions.length);
    if (!sessions.length) {
      wrap.innerHTML = emptyState({icon: 'search', title: '还没有澄清会话', hint: '点右上角「新需求」开始一条', plain: true});
      return;
    }
    const active = activeSession();
    wrap.innerHTML = sessions.map(session => {
      const label = session.demandId ? '已进需求池' : session.status === 'done' ? '已澄清' : '澄清中';
      const when = timeText(session.updatedAt);
      return `<button type="button" class="ai-session${active && active.id === session.id ? ' active' : ''}" data-ai="clarify-open" data-id="${escapeHtml(session.id)}">
  <strong>${escapeHtml(session.title)}</strong>
  <span>${escapeHtml(when)} · ${session.messages.length} 句</span>
  <div class="ai-session-foot"><span class="ai-pill${session.demandId ? ' is-done' : ' is-open'}">${label}</span></div>
</button>`;
    }).join('');
  }

  function renderClarifyChat() {
    const wrap = host?.querySelector('#aiClarifyChat');
    if (!wrap) return;
    const session = activeSession();
    if (!session) {
      wrap.innerHTML = `<div class="ai-blocks">${emptyState({icon: 'search', title: '还没有澄清会话', hint: '点右上角「新需求」，我会先跟你打招呼', fill: true})}</div>`;
      return;
    }
    const picked = planner?.listDemands ? planner.listDemands().find(item => item.id === session.demandId) : null;
    wrap.innerHTML = `
<div class="ai-chat-head">
  <div class="ai-chat-title"><strong>${escapeHtml(session.title)}</strong><small>${picked ? '已关联需求：' + escapeHtml(picked.title) : '还没有写入需求池'}</small></div>
  <span class="ai-pill ${session.demandId ? 'is-done' : 'is-open'}">${session.demandId ? '已进需求池' : '澄清中'}</span>
</div>
<div class="ai-thread" id="aiClarifyThread">${threadHtml(session.messages, busy.clarify ? '正在想下一个问题…' : '')}</div>
${session.messages.some(message => message.role === 'me') ? '' : starterChips()}
${composerHtml('把顾问/客户的原话贴进来，或补充上一轮的回答（Ctrl+Enter 发送）', 'clarify')}`;
    wireComposer('#aiClarifyChat');
    scrollThread('#aiClarifyThread');
  }

  function starterChips() {
    const starters = [
      ['贴一段客户原话', '顾问转达的客户原话：'],
      ['我没想清楚，先聊', '我手上有个模糊的需求，想请你帮我一层层问清楚：'],
      ['上次评审被问了', '上次评审有人追问这个需求的价值和验收，你帮我准备一下：']
    ];
    return '<div class="ai-chips" style="padding:0 14px 10px">' + starters.map(([label, text]) =>
      `<button type="button" class="ai-chip" data-ai="clarify-prefill" data-text="${escapeHtml(text)}">${escapeHtml(label)}</button>`).join('') + '</div>';
  }

  function clarifyCardFields(session) {
    const result = session.result || {};
    const criteria = (result.criteria || []).join('\n');
    const questions = (result.questions || []).join('\n');
    return `
<div class="ai-field"><label>客户问题 <span>谁在什么场景遇到什么麻烦</span></label>
<textarea data-field="problem" rows="3" placeholder="粘贴或手动整理">${escapeHtml(result.problem || '')}</textarea></div>
<div class="ai-field"><label>期望结果</label>
<textarea data-field="outcome" rows="3" placeholder="做完之后客户能做什么">${escapeHtml(result.outcome || '')}</textarea></div>
<div class="ai-field"><label>验收标准 <span>一行一条</span></label>
<textarea data-field="criteria" rows="3" placeholder="一行一条，可直接勾">${escapeHtml(criteria)}</textarea></div>
<div class="ai-field"><label>待确认问题 <span>还没问清的</span></label>
<textarea data-field="questions" rows="3" placeholder="一行一条">${escapeHtml(questions)}</textarea></div>
<div class="ai-field-row">
  <div class="ai-field"><label>建议优先级</label>
    <select data-field="priority">${PRIORITY_ORDER.map(id => `<option value="${id}"${result.priority === id ? ' selected' : ''}>${PRIORITY_LABEL[id]}</option>`).join('')}</select>
  </div>
  <div class="ai-field"><label>粗估工时 <span>人日</span></label>
    <input type="number" min="0" max="400" step="0.5" data-field="hours" value="${Number(result.hours) || 0}">
  </div>
</div>`;
  }

  function demandOptions(selected) {
    const list = planner?.listDemands ? planner.listDemands() : [];
    const options = ['<option value="">＋ 新建一条需求</option>'];
    for (const item of list) {
      options.push(`<option value="${escapeHtml(item.id)}"${item.id === selected ? ' selected' : ''}>${escapeHtml(item.title)}</option>`);
    }
    return options.join('');
  }

  function renderClarifyCard() {
    const wrap = host?.querySelector('#aiClarifyCard');
    if (!wrap) return;
    const session = activeSession();
    if (!session) {
      wrap.innerHTML = `<div class="ai-card-head"><h3>澄清结论</h3></div><div class="ai-card-scroll">${emptyState({icon: 'grid', title: '结论会出现在这里', hint: '聊几轮之后自动填，也可以直接手写', plain: true})}</div>`;
      return;
    }
    const target = runtime.demandTarget || session.demandId || '';
    const written = session.demandId ? '已写入需求池' : '';
    wrap.innerHTML = `
<div class="ai-card-head"><h3>澄清结论</h3><span class="ai-pill">${session.result ? '自动整理' : '待生成'}</span></div>
<div class="ai-card-scroll" id="aiClarifyCardBody">
  <p class="ai-note">左边聊到的内容会自动填进这四块，随时可以手改；手改过的字段不会被后面的回答覆盖。</p>
  ${clarifyCardFields(session)}
</div>
<div class="ai-card-foot">
  <div class="ai-target">
    <select id="aiClarifyTarget">${demandOptions(target)}</select>
  </div>
  <button type="button" class="plan-btn primary" data-ai="clarify-write">写入需求池</button>
  <button type="button" class="plan-btn" data-ai="clarify-copy">复制为 Markdown</button>
  ${written ? `<div class="ai-result-line">✓ ${written}</div>` : ''}
</div>`;
    const body = wrap.querySelector('#aiClarifyCardBody');
    body?.addEventListener('input', event => {
      const field = event.target?.dataset?.field;
      if (!field) return;
      markTouched(session, field);
      const value = event.target.value;
      if (field === 'criteria' || field === 'questions') {
        session.result[field] = value.split('\n').map(item => item.trim()).filter(Boolean);
      } else if (field === 'hours') {
        session.result.hours = Math.max(0, Number(value) || 0);
      } else {
        session.result[field] = value;
      }
      session.updatedAt = stamp();
      touch();
    });
    body?.addEventListener('change', event => {
      const field = event.target?.dataset?.field;
      if (field === 'priority') { session.result.priority = event.target.value; markTouched(session, 'priority'); session.updatedAt = stamp(); touch(); }
      flush();
    });
    const select = wrap.querySelector('#aiClarifyTarget');
    select?.addEventListener('change', () => { runtime.demandTarget = select.value; });
  }

  function markTouched(session, field) {
    if (!runtime.touched.has(session.id)) runtime.touched.set(session.id, new Set());
    runtime.touched.get(session.id).add(field);
  }

  function mergeClarifyResult(session, result) {
    if (!result || typeof result !== 'object') return;
    const touched = runtime.touched.get(session.id) || new Set();
    const assign = (field, value, empty) => {
      if (touched.has(field)) return;
      if (value === undefined || value === null) return;
      if (Array.isArray(value) ? !value.length : !String(value).trim()) { if (empty) session.result[field] = value; return; }
      session.result[field] = value;
    };
    assign('problem', result.problem, true);
    assign('outcome', result.outcome, true);
    assign('criteria', Array.isArray(result.criteria) ? result.criteria.filter(Boolean) : null, true);
    assign('questions', Array.isArray(result.questions) ? result.questions.filter(Boolean) : null, true);
    assign('priority', PRIORITY_ORDER.includes(result.priority) ? result.priority : null);
    assign('hours', Number(result.hours) > 0 ? Number(result.hours) : null);
  }

  async function sendClarify(text) {
    const session = activeSession();
    if (!session || busy.clarify) return;
    const first = !session.messages.some(message => message.role === 'me');
    session.messages.push({id: rid('m'), role: 'me', content: text, at: stamp()});
    if (first || session.title === '未命名澄清') session.title = text.replace(/\s+/g, ' ').slice(0, 24);
    session.updatedAt = stamp();
    busy.clarify = true;
    touch();
    renderClarifySessions();
    renderClarifyChat();
    try {
      const answer = await ask('clarify', session.messages, store.clarify.prompt, {userName: userName(), today: todayText()});
      session.messages.push({id: rid('m'), role: 'ai', content: String(answer.reply || '（这次没有拿到回复）'), at: stamp()});
      mergeClarifyResult(session, answer.result);
    } catch (error) {
      session.messages.push({id: rid('m'), role: 'ai', content: '这次没问到结果：' + error.message, error: true, at: stamp()});
    } finally {
      busy.clarify = false;
      session.updatedAt = stamp();
      touch();
      renderClarifySessions();
      renderClarifyChat();
      renderClarifyCard();
    }
  }

  function clarifyMarkdown(session) {
    const result = session.result || {};
    const line = (title, items) => (items && items.length ? `## ${title}\n${items.map(item => '- ' + item).join('\n')}\n\n` : '');
    return `# 需求澄清：${session.title}\n\n- 来源：AI 需求澄清会话\n- 日期：${todayText()}\n\n## 客户问题\n${result.problem || '（待补充）'}\n\n## 期望结果\n${result.outcome || '（待补充）'}\n\n${line('验收标准', result.criteria)}${line('待确认问题', result.questions)}## 建议优先级 / 粗估工时\n${PRIORITY_LABEL[result.priority] || '中'} / ${Number(result.hours) || 0} 人日\n`;
  }

  async function writeClarifyDemand() {
    const session = activeSession();
    if (!session) return;
    if (!planner?.saveDemandFromAI) { toast('事项模块还没准备好'); return; }
    const result = session.result || {};
    const target = runtime.demandTarget || session.demandId || '';
    const title = (session.title && session.title !== '未命名澄清' ? session.title : (result.problem || '').split('\n')[0]).slice(0, 60) || '未命名需求';
    if (!result.problem && !result.outcome) { toast('左侧结论还是空的，先聊两轮或手写一点内容'); return; }
    try {
      const saved = await planner.saveDemandFromAI({
        id: target || '',
        title,
        problem: result.problem || '',
        outcome: result.outcome || '',
        acceptance: (result.criteria || []).join('\n'),
        description: (result.questions || []).length ? '待确认问题：\n' + (result.questions || []).map(item => '- ' + item).join('\n') : '',
        priority: PRIORITY_ORDER.includes(result.priority) ? result.priority : 'medium',
        source: 'AI 需求澄清'
      });
      if (!saved) { toast('需求没能写入'); return; }
      session.demandId = saved.id;
      session.status = 'done';
      session.updatedAt = stamp();
      runtime.demandTarget = saved.id;
      touch();
      await flush();
      toast(target ? '已更新需求：' + saved.title : '已写入需求池：' + saved.title);
      renderClarifySessions();
      renderClarifyChat();
      renderClarifyCard();
    } catch (error) {
      toast('写入需求池失败：' + error.message);
    }
  }

  /* ------------------------------------------------------------ ② 会议纪要 */
  async function openMinutes() {
    await ensure();
    const records = store.minutes.records || [];
    runtime.minutesId = runtime.minutesId && records.some(item => item.id === runtime.minutesId) ? runtime.minutesId : (records[0]?.id || '');
    host.innerHTML = `
<header class="topbar plan-topbar ai-topbar">
  <div class="top-title"><h1>会议纪要</h1><p class="plan-sub">贴一段会议记录，提炼摘要、决策和行动项，再挑要进事项的那些</p></div>
  <div class="plan-top-actions">
    <button type="button" class="plan-btn" data-ai="minutes-prompt">助手设置</button>
  </div>
</header>
<div class="ai-body is-double">
  <aside class="ai-card">
    <div class="ai-card-head"><h3>会议原文</h3><span class="ai-pill">只存本机</span></div>
    <div class="ai-card-scroll" style="padding:0">
      <div class="ai-minutes-input">
        <input id="aiMinutesTitle" placeholder="会议名称（可空，默认用日期）" aria-label="会议名称">
        <textarea id="aiMinutesRaw" placeholder="把会议记录、群聊记录原样贴进来，不用整理"></textarea>
        <div class="ai-minutes-run">
          <button type="button" class="plan-btn primary" data-ai="minutes-run">提炼摘要与行动项</button>
          <span class="ai-hint">提炼结果会存进下面的历史，随时能翻</span>
        </div>
      </div>
      <div class="ai-minutes-input" style="border-top:1px solid var(--ai-line)">
        <label class="ai-hint" for="aiMinutesHistory">历史纪要</label>
        <div class="ai-history" id="aiMinutesHistory"></div>
      </div>
    </div>
  </aside>
  <section class="ai-chat" id="aiMinutesResult"></section>
</div>`;
    renderMinutesHistory();
    renderMinutesResult();
  }

  function currentRecord() {
    return (store.minutes.records || []).find(item => item.id === runtime.minutesId) || null;
  }

  function renderMinutesHistory() {
    const wrap = host?.querySelector('#aiMinutesHistory');
    if (!wrap) return;
    const records = store.minutes.records || [];
    if (!records.length) { wrap.innerHTML = '<p class="ai-hint">还没有提炼过的纪要</p>'; return; }
    const tagOf = record => record.status === 'pending' ? '<i class="ai-history-tag is-busy">提炼中</i>'
      : record.status === 'failed' ? '<i class="ai-history-tag is-fail">失败</i>' : '';
    wrap.innerHTML = records.map(record => `<button type="button" class="ai-history-item${record.id === runtime.minutesId ? ' active' : ''}" data-ai="minutes-open" data-id="${escapeHtml(record.id)}">
  <span>${escapeHtml(record.title)}${tagOf(record)}</span><small>${escapeHtml(timeText(record.createdAt))}</small>
</button>`).join('');
  }

  function pickOf(actionId, fallback = true) {
    return runtime.picks.has(actionId) ? runtime.picks.get(actionId) : fallback;
  }

  function renderMinutesResult() {
    const wrap = host?.querySelector('#aiMinutesResult');
    if (!wrap) return;
    const record = currentRecord();
    if (!record) {
      stopMinutesTicker();
      wrap.innerHTML = `<div class="ai-chat-head"><h3>提炼结果</h3></div><div class="ai-blocks">${emptyState({icon: 'weekly', title: '还没有提炼结果', hint: '左边贴一段会议记录，点「提炼摘要与行动项」', fill: true})}</div>`;
      return;
    }
    if (record.status === 'pending') {
      wrap.innerHTML = `
<div class="ai-chat-head">
  <div class="ai-chat-title"><strong>${escapeHtml(record.title)}</strong><small>${escapeHtml(timeText(record.createdAt))} · 正在提炼</small></div>
  <span class="ai-pill is-busy">提炼中</span>
</div>
<div class="ai-blocks">
  <div class="ai-block">
    <div class="ai-pending-line">
      <span class="ai-thinking"><i></i><i></i><i></i></span>
      <strong>正在读这段会议记录…</strong>
      <span class="ai-hint" data-ai-elapsed>已等 0 秒</span>
    </div>
    <p class="ai-hint">通常 30-90 秒（长录音更久）；可以切到别的页面干活，回来结果还在。这篇已经存进左边历史了。</p>
    <pre class="ai-pending-raw">${escapeHtml(String(record.raw || '').slice(0, 400))}</pre>
  </div>
</div>`;
      startMinutesTicker();
      return;
    }
    stopMinutesTicker();
    if (record.status === 'failed') {
      wrap.innerHTML = `
<div class="ai-chat-head">
  <div class="ai-chat-title"><strong>${escapeHtml(record.title)}</strong><small>${escapeHtml(timeText(record.createdAt))} · 没有提炼成功</small></div>
  <button type="button" class="ai-mini primary" data-ai="minutes-retry" data-id="${escapeHtml(record.id)}">重新提炼</button>
</div>
<div class="ai-blocks">
  <div class="ai-block">
    <h4>失败原因</h4>
    <div class="ai-block-body">
      <p>${escapeHtml(record.error || '这次没有拿到结果')}</p>
      <p class="ai-hint">原文还在本机，点「重新提炼」不用重贴。</p>
    </div>
  </div>
</div>`;
      return;
    }
    const pending = record.actions.filter(action => !action.taskId).length;
    wrap.innerHTML = `
<div class="ai-chat-head">
  <div class="ai-chat-title"><strong>${escapeHtml(record.title)}</strong><small>${escapeHtml(timeText(record.createdAt))} · ${record.actions.length} 条行动项</small></div>
  <div style="display:flex;gap:6px">
    <button type="button" class="ai-mini${runtime.dropArm === record.id ? ' is-danger' : ''}" data-ai="minutes-drop" data-id="${escapeHtml(record.id)}">${runtime.dropArm === record.id ? '再点一次删除' : '删除这篇'}</button>
    <button type="button" class="ai-mini" data-ai="minutes-copy">复制摘要</button>
    <button type="button" class="ai-mini primary" data-ai="minutes-add-picked"${pending ? '' : ' disabled'}>勾选的加入事项</button>
  </div>
</div>
<div class="ai-blocks">
  <div class="ai-block">
    <h4>摘要<span class="ai-pill">${record.summary.length} 条</span></h4>
    <div class="ai-block-body">${record.summary.length ? '<ul>' + record.summary.map(item => '<li>' + escapeHtml(item) + '</li>').join('') + '</ul>' : '<p>这次没提炼出摘要</p>'}</div>
  </div>
  <div class="ai-block">
    <h4>决策<span class="ai-pill">${record.decisions.length} 条</span></h4>
    <div class="ai-block-body">${record.decisions.length ? '<ul>' + record.decisions.map(item => '<li>' + escapeHtml(item) + '</li>').join('') + '</ul>' : '<p>会上没有形成明确决策</p>'}</div>
  </div>
  <div class="ai-block">
    <h4>行动项<span class="ai-pill">${record.actions.length} 条 · 未加入 ${pending}</span></h4>
    <div class="ai-block-body" id="aiMinutesActions">
      ${record.actions.length ? record.actions.map(action => actionHtml(record, action)).join('') : '<p>没有识别到行动项，可以在原文里补充「谁做什么、什么时候前」</p>'}
    </div>
  </div>
</div>`;
  }

  function actionHtml(record, action) {
    const slug = escapeHtml(action.id);
    return `<div class="ai-action">
  <input type="checkbox" data-act-pick="${slug}"${pickOf(action.id) ? ' checked' : ''} aria-label="选择这条行动项"${action.taskId ? ' disabled' : ''}>
  <div class="ai-action-main">
    <div class="ai-action-what">${escapeHtml(action.what)}</div>
    <div class="ai-action-meta">
      ${action.who ? `<span class="ai-tag">${escapeHtml(action.who)}</span>` : ''}
      ${action.due ? `<span class="ai-tag is-due">${escapeHtml(action.due)}</span>` : ''}
      <span class="ai-tag">${PRIORITY_LABEL[action.priority] || '中'}优先</span>
      ${action.kind === 'demand' ? '<span class="ai-tag is-demand">更像需求</span>' : ''}
      ${action.taskId ? '<span class="ai-tag">已加入事项</span>' : ''}
    </div>
  </div>
  <div class="ai-action-buttons">
    <button type="button" class="ai-mini${action.taskId ? '' : ' primary'}" data-ai="minutes-to-task" data-record="${escapeHtml(record.id)}" data-action="${slug}"${action.taskId ? ' disabled' : ''}>${action.taskId ? '已加入' : '加入事项'}</button>
    <button type="button" class="ai-mini" data-ai="minutes-to-demand" data-record="${escapeHtml(record.id)}" data-action="${slug}">存需求池</button>
  </div>
</div>`;
  }

  async function runMinutes() {
    if (busy.minutes) return;
    const raw = host?.querySelector('#aiMinutesRaw')?.value.trim() || '';
    const title = host?.querySelector('#aiMinutesTitle')?.value.trim() || '';
    if (raw.length < 10) { toast('先把会议记录贴进来'); return; }
    await extractMinutes({raw, title, recordId: ''});
  }

  /** 点下去就先落一笔「提炼中」的纪要：左边历史立刻有条目，右边结果立刻有状态，不会像没反应。 */
  async function extractMinutes({raw, title, recordId}) {
    if (busy.minutes) return;
    busy.minutes = true;
    const button = host?.querySelector('[data-ai="minutes-run"]');
    if (button) { button.disabled = true; button.classList.add('is-busy'); button.textContent = '正在提炼…'; }
    const text = String(raw || '').slice(0, 20000);
    let record = recordId ? (store.minutes.records || []).find(item => item.id === recordId) : null;
    if (record) {
      record.status = 'pending';
      record.error = '';
      record.startedAt = stamp();
    } else {
      record = {
        id: rid('n'),
        title: title || '会议纪要 ' + todayText(),
        raw: text,
        summary: [],
        decisions: [],
        actions: [],
        status: 'pending',
        error: '',
        startedAt: stamp(),
        createdAt: stamp()
      };
      store.minutes.records = [record, ...(store.minutes.records || [])].slice(0, 80);
    }
    runtime.minutesId = record.id;
    if (host) {
      const area = host.querySelector('#aiMinutesRaw'); if (area) area.value = '';
      const name = host.querySelector('#aiMinutesTitle'); if (name) name.value = '';
    }
    touch();
    renderMinutesHistory();
    renderMinutesResult();
    await flush();
    try {
      const answer = await ask('minutes', [{role: 'me', content: record.raw}], store.minutes.prompt, {userName: userName(), today: todayText()});
      record.summary = Array.isArray(answer.summary) ? answer.summary.filter(Boolean).slice(0, 10) : [];
      record.decisions = Array.isArray(answer.decisions) ? answer.decisions.filter(Boolean).slice(0, 10) : [];
      record.actions = (Array.isArray(answer.actions) ? answer.actions : []).slice(0, 40).map(item => ({
        id: rid('a'),
        what: String(item.what || '').slice(0, 300),
        who: String(item.who || '').slice(0, 40),
        due: DAY_RE.test(String(item.due || '')) ? item.due : '',
        priority: PRIORITY_ORDER.includes(item.priority) ? item.priority : 'medium',
        kind: item.kind === 'demand' ? 'demand' : 'task',
        taskId: ''
      })).filter(item => item.what);
      record.status = 'done';
      record.error = '';
      record.finishedAt = stamp();
      touch();
      await flush();
      renderMinutesHistory();
      renderMinutesResult();
      toast(`提炼完成：${record.summary.length} 条摘要、${record.actions.length} 条行动项`);
    } catch (error) {
      record.status = 'failed';
      record.error = String(error && error.message ? error.message : error || '提炼失败').slice(0, 200);
      record.finishedAt = stamp();
      touch();
      renderMinutesHistory();
      renderMinutesResult();
      toast('提炼失败：' + record.error);
    } finally {
      busy.minutes = false;
      if (button) { button.disabled = false; button.classList.remove('is-busy'); button.textContent = '提炼摘要与行动项'; }
    }
  }

  function stopMinutesTicker() {
    if (runtime.minutesTimer) { clearInterval(runtime.minutesTimer); runtime.minutesTimer = 0; }
  }

  function startMinutesTicker() {
    stopMinutesTicker();
    const tick = () => {
      const node = host?.querySelector('[data-ai-elapsed]');
      if (!node) { stopMinutesTicker(); return; }
      const record = currentRecord();
      const started = Date.parse((record && record.startedAt) || '') || Date.now();
      node.textContent = '已等 ' + Math.max(0, Math.round((Date.now() - started) / 1000)) + ' 秒';
    };
    tick();
    runtime.minutesTimer = setInterval(tick, 1000);
  }

  function findAction(recordId, actionId) {
    const record = (store.minutes.records || []).find(item => item.id === recordId);
    const action = record?.actions.find(item => item.id === actionId) || null;
    return {record, action};
  }

  async function actionToTask(recordId, actionId, quiet) {
    const {record, action} = findAction(recordId, actionId);
    if (!action || action.taskId) return false;
    if (!planner?.addTaskFromAI) { toast('事项模块还没准备好'); return false; }
    try {
      const task = await planner.addTaskFromAI({
        title: action.what,
        due: action.due,
        priority: action.priority,
        note: '来自会议纪要：' + (record?.title || '')
      });
      if (!task) return false;
      action.taskId = task.id;
      touch();
      if (!quiet) { await flush(); renderMinutesResult(); toast('已加入事项：' + task.title); }
      return true;
    } catch (error) {
      if (!quiet) toast('加入事项失败：' + error.message);
      return false;
    }
  }

  async function actionToDemand(recordId, actionId) {
    const {record, action} = findAction(recordId, actionId);
    if (!action) return;
    if (!planner?.saveDemandFromAI) { toast('事项模块还没准备好'); return; }
    try {
      const saved = await planner.saveDemandFromAI({
        title: action.what.slice(0, 60),
        problem: record?.summary.join('\n') || action.what,
        priority: action.priority,
        source: '会议纪要：' + (record?.title || '')
      });
      if (saved) { await flush(); toast('已存入需求池：' + saved.title); }
    } catch (error) {
      toast('存入需求池失败：' + error.message);
    }
  }

  async function addPicked() {
    const record = currentRecord();
    if (!record) return;
    const picked = record.actions.filter(action => !action.taskId && pickOf(action.id));
    if (!picked.length) { toast('先在行动项前面打勾'); return; }
    let done = 0;
    for (const action of picked) {
      if (await actionToTask(record.id, action.id, true)) done += 1;
    }
    await flush();
    renderMinutesResult();
    toast(done ? `已加入 ${done} 条事项` : '没有加入成功');
  }

  /* ------------------------------------------------------------ ③ 建单助手 */
  async function openTicket() {
    await ensure();
    const drafts = store.tickets.drafts || [];
    runtime.draftId = runtime.draftId && drafts.some(item => item.id === runtime.draftId) ? runtime.draftId : (drafts[0]?.id || '');
    host.innerHTML = `
<header class="topbar plan-topbar ai-topbar">
  <div class="top-title"><h1>建单助手</h1><p class="plan-sub">说说要建什么单，我整理成工单草稿；你确认后我才会真的提交到 Jira</p></div>
  <div class="plan-top-actions">
    <button type="button" class="plan-btn" data-ai="ticket-prompt">助手设置</button>
    <button type="button" class="plan-btn primary" data-ai="ticket-new">＋ 新工单</button>
  </div>
</header>
<div class="ai-body">
  <aside class="ai-sessions">
    <div class="ai-sessions-head"><h3>草稿箱</h3><span class="ai-pill" id="aiTicketCount">0</span></div>
    <div class="ai-sessions-scroll" id="aiTicketList"></div>
  </aside>
  <section class="ai-chat" id="aiTicketChat"></section>
  <aside class="ai-card" id="aiTicketCard"></aside>
</div>`;
    renderTicketList();
    renderTicketChat();
    renderTicketCard();
    ensureJiraMeta();
  }

  function currentDraft() {
    return (store.tickets.drafts || []).find(item => item.id === runtime.draftId) || null;
  }

  function draftTitle(draft) {
    return draft.summary || '未命名工单';
  }

  function renderTicketList() {
    const wrap = host?.querySelector('#aiTicketList');
    const count = host?.querySelector('#aiTicketCount');
    if (!wrap) return;
    const drafts = store.tickets.drafts || [];
    if (count) count.textContent = String(drafts.length);
    if (!drafts.length) {
      wrap.innerHTML = emptyState({icon: 'batch', title: '草稿箱是空的', hint: '点右上角「新工单」，说一句就行', plain: true});
      return;
    }
    wrap.innerHTML = drafts.map(draft => {
      const label = draft.status === 'created' ? draft.jiraKey || '已创建' : draft.status === 'failed' ? '创建失败' : '草稿';
      const pill = draft.status === 'created' ? ' is-done' : draft.status === 'failed' ? ' is-bad' : ' is-open';
      return `<button type="button" class="ai-session${draft.id === runtime.draftId ? ' active' : ''}" data-ai="ticket-open" data-id="${escapeHtml(draft.id)}">
  <strong>${escapeHtml(draftTitle(draft))}</strong>
  <span>${escapeHtml(draft.issueType || '未选类型')} · ${escapeHtml(timeText(draft.updatedAt))}</span>
  <div class="ai-session-foot"><span class="ai-pill${pill}">${escapeHtml(label)}</span></div>
</button>`;
    }).join('');
  }

  function renderTicketChat() {
    const wrap = host?.querySelector('#aiTicketChat');
    if (!wrap) return;
    const draft = currentDraft();
    if (!draft) {
      wrap.innerHTML = `<div class="ai-chat-head"><h3>描述诉求</h3></div><div class="ai-blocks">${emptyState({icon: 'batch', title: '还没有在建的工单', hint: '点右上角「新工单」，用一句话说要建什么', fill: true})}</div>`;
      return;
    }
    wrap.innerHTML = `
<div class="ai-chat-head">
  <div class="ai-chat-title"><strong>${escapeHtml(draftTitle(draft))}</strong><small>${draft.jiraKey ? '已创建：' + escapeHtml(draft.jiraKey) : '草稿，还没提交到 Jira'}</small></div>
  <span class="ai-pill ${draft.status === 'created' ? 'is-done' : draft.status === 'failed' ? 'is-bad' : 'is-open'}">${draft.status === 'created' ? '已创建' : draft.status === 'failed' ? '创建失败' : '草稿'}</span>
</div>
<div class="ai-thread" id="aiTicketThread">${threadHtml(draft.messages || [], busy.ticket ? '正在整理工单…' : '')}</div>
${composerHtml('描述一下要建什么单，缺什么我会追问（Ctrl+Enter 发送）', 'ticket')}`;
    wireComposer('#aiTicketChat');
    scrollThread('#aiTicketThread');
  }

  async function ensureJiraMeta() {
    if (jira.state === 'ready' || jira.state === 'failed') return jira;
    jira.state = 'loading';
    try {
      const meta = await call('jiraCreateMeta');
      jira.project = meta?.project || '';
      jira.types = Array.isArray(meta?.types) ? meta.types : [];
      jira.error = '';
      jira.state = 'ready';
      syncDraftTypes();
    } catch (error) {
      jira.error = error.message;
      jira.state = 'failed';
    }
    if (host && page === 'ai-ticket') renderTicketCard();
    return jira;
  }

  function typeOf(draft) {
    return jira.types.find(type => type.id === draft.issueTypeId) || jira.types.find(type => type.name === draft.issueType) || null;
  }

  function typeOptions(draft) {
    const names = jira.types.map(type => type.name);
    const options = ['<option value=""' + (draft.issueType ? '' : ' selected') + '>' + (jira.state === 'ready' ? '（未选类型）' : '（读取中…）') + '</option>'];
    for (const type of jira.types) {
      options.push(`<option value="${escapeHtml(type.name)}"${draft.issueType === type.name ? ' selected' : ''}>${escapeHtml(type.name)}${type.subtask ? '（子任务）' : ''}</option>`);
    }
    // AI 写的类型名和这个站点对不上时，也要让用户看见它原本的判断
    if (draft.issueType && !names.includes(draft.issueType)) {
      options.unshift(`<option value="${escapeHtml(draft.issueType)}" selected>${escapeHtml(draft.issueType)}（AI 判断，站点里没有同名类型）</option>`);
    }
    return options.join('');
  }

  const TYPE_SYNONYMS = [
    [/缺陷|bug|故障|线上问题|异常/i, [/故障/, /线上异常/]],
    [/需求|功能|story|feature|改进/i, [/新功能/, /故事/, /需求变更/]],
    [/子任务|subtask/i, [/子任务/, /长期子任务/]],
    [/杂事|任务|task|资料/i, [/任务/, /日常综合事务/]]
  ];

  function closestType(wanted) {
    for (const [pattern, candidates] of TYPE_SYNONYMS) {
      if (!pattern.test(wanted)) continue;
      for (const candidate of candidates) {
        const matched = jira.types.find(type => candidate.test(type.name));
        if (matched) return matched;
      }
    }
    return null;
  }

  /** 草稿里的类型名可能和站点里的名字有出入：能对上就自动补 issueTypeId。 */
  function syncDraftTypes() {
    if (!jira.types.length) return;
    for (const draft of store.tickets.drafts || []) {
      if (draft.issueTypeId) continue;
      const wanted = String(draft.issueType || '').trim();
      if (!wanted) continue;
      const matched = jira.types.find(type => type.name === wanted)
        || jira.types.find(type => type.name.includes(wanted) || wanted.includes(type.name))
        || jira.types.find(type => type.name.includes('缺陷') && wanted.includes('缺陷'))
        || jira.types.find(type => type.name.includes('需求') && /需求|功能|story/i.test(wanted))
        || closestType(wanted);
      if (matched) { draft.issueType = matched.name; draft.issueTypeId = matched.id; }
    }
  }

  function fieldOf(type, id) {
    return type?.fields?.find(field => field.id === id) || null;
  }

  function renderTicketCard() {
    const wrap = host?.querySelector('#aiTicketCard');
    if (!wrap) return;
    const draft = currentDraft();
    if (!draft) {
      wrap.innerHTML = `<div class="ai-card-head"><h3>工单草稿</h3></div><div class="ai-card-scroll">${emptyState({icon: 'batch', title: '草稿卡', hint: '新建工单后，这里显示要提交的字段', plain: true})}</div>`;
      return;
    }
    const type = typeOf(draft);
    const priorityField = fieldOf(type, 'priority');
    const allowed = priorityField?.allowed || [];
    const requiredCustom = (type?.fields || []).filter(field => field.required && /^customfield_/.test(field.id));
    const metaLine = jira.state === 'failed'
      ? `<p class="ai-note is-warn">读不到 Jira 建单字段：${escapeHtml(jira.error)}。可以先整理草稿，配好连接再提交。</p>`
      : jira.state === 'ready'
        ? `<p class="ai-note">项目 ${escapeHtml(jira.project)} · ${jira.types.length} 个可用类型</p>`
        : '<p class="ai-note">正在读取 Jira 建单字段…</p>';
    wrap.innerHTML = `
<div class="ai-card-head"><h3>工单草稿</h3><span class="ai-pill${draft.status === 'created' ? ' is-done' : ''}">${draft.status === 'created' ? '已创建' : '待确认'}</span></div>
<div class="ai-card-scroll" id="aiTicketCardBody">
  ${metaLine}
  <div class="ai-field"><label>类型</label>
    <select data-field="issueType">${typeOptions(draft)}</select>
  </div>
  <div class="ai-field"><label>标题</label>
    <input type="text" data-field="summary" maxlength="250" value="${escapeHtml(draft.summary)}" placeholder="动词开头，一眼看懂做什么">
  </div>
  <div class="ai-field"><label>描述 <span>背景 / 要做什么 / 验收要点</span></label>
    <textarea data-field="description" rows="7">${escapeHtml(draft.description)}</textarea>
  </div>
  <div class="ai-field-row">
    <div class="ai-field"><label>优先级</label>
      <select data-field="priority">${['', ...allowed].map(name => `<option value="${escapeHtml(name)}"${(draft.priorityName || '') === name ? ' selected' : ''}>${escapeHtml(name || '不设置')}</option>`).join('')}</select>
    </div>
    <div class="ai-field"><label>经办人</label>
      <input type="text" data-field="assignee" value="${escapeHtml(draft.assignee)}" placeholder="账号，可空">
    </div>
  </div>
  <div class="ai-field"><label>父需求 / 父单 ${type?.subtask ? '<span>子任务必填</span>' : '<span>可空</span>'}</label>
    <input type="text" data-field="parentKey" value="${escapeHtml(draft.parentKey)}" placeholder="EXEPD-123456">
  </div>
  ${requiredCustom.length ? `<p class="ai-note">这个类型还有 ${requiredCustom.length} 个 Jira 必填字段：${requiredCustom.map(field => escapeHtml(field.name)).join('、')}</p>` : ''}
  ${requiredCustom.map(field => `<div class="ai-field"><label>${escapeHtml(field.name)} <span>${escapeHtml(field.id)}</span></label>
    <input type="text" data-custom="${escapeHtml(field.id)}" value="${escapeHtml(draft.customFields?.[field.id] || '')}"></div>`).join('')}
  ${(draft.missing || []).length ? `<p class="ai-note">还缺这些信息：${draft.missing.map(item => escapeHtml(item)).join('、')}</p>` : ''}
  ${draft.error ? `<p class="ai-note is-bad">${escapeHtml(draft.error)}</p>` : ''}
  ${draft.jiraKey ? `<div class="ai-result-line">✓ 已创建 <code>${escapeHtml(draft.jiraKey)}</code></div>` : ''}
</div>
<div class="ai-card-foot">
  ${draft.status === 'created'
    ? `<button type="button" class="plan-btn" data-ai="ticket-open-jira">打开 Jira</button>
       <button type="button" class="plan-btn" data-ai="ticket-copy-key">复制单号 ${escapeHtml(draft.jiraKey)}</button>`
    : `<button type="button" class="plan-btn primary" data-ai="ticket-create"${jira.state === 'ready' ? '' : ' disabled'}>确认创建这条工单</button>
       <span class="ai-hint" style="text-align:center">提交前会再核对一次 Jira 的必填字段</span>`}
</div>`;
    const body = wrap.querySelector('#aiTicketCardBody');
    body?.addEventListener('input', event => {
      const field = event.target?.dataset?.field;
      const custom = event.target?.dataset?.custom;
      if (custom) {
        draft.customFields = {...(draft.customFields || {}), [custom]: event.target.value};
      } else if (field === 'summary') {
        draft.summary = event.target.value.slice(0, 250);
      } else if (field) {
        draft[field] = event.target.value;
      } else {
        return;
      }
      draft.updatedAt = stamp();
      touch();
      if (field === 'summary') renderTicketList();
    });
    body?.addEventListener('change', event => {
      const field = event.target?.dataset?.field;
      if (field !== 'issueType' && field !== 'priority') { touch(); flush(); return; }
      if (field === 'issueType') {
        const picked = jira.types.find(item => item.name === event.target.value) || null;
        draft.issueType = picked ? picked.name : '';
        draft.issueTypeId = picked ? picked.id : '';
      } else {
        draft.priorityName = event.target.value;
      }
      draft.updatedAt = stamp();
      touch();
      renderTicketCard();
    });
  }

  async function sendTicket(text) {
    const draft = currentDraft();
    if (!draft || busy.ticket) return;
    draft.messages = draft.messages || [];
    draft.messages.push({id: rid('m'), role: 'me', content: text, at: stamp()});
    busy.ticket = true;
    touch();
    renderTicketChat();
    try {
      await ensureJiraMeta();
      const context = {
        userName: userName(),
        today: todayText(),
        project: jira.project,
        issueTypes: jira.types.map(type => type.name)
      };
      const answer = await ask('ticket', draft.messages, store.tickets.prompt, context);
      draft.messages.push({id: rid('m'), role: 'ai', content: String(answer.reply || '草稿已更新，右侧确认即可。'), at: stamp()});
      applyDraftAnswer(draft, answer);
    } catch (error) {
      draft.messages.push({id: rid('m'), role: 'ai', content: '这次没整理出来：' + error.message, error: true, at: stamp()});
    } finally {
      busy.ticket = false;
      draft.updatedAt = stamp();
      touch();
      renderTicketList();
      renderTicketChat();
      renderTicketCard();
    }
  }

  function applyDraftAnswer(draft, answer) {
    const incoming = answer?.draft && typeof answer.draft === 'object' ? answer.draft : {};
    const typeName = String(incoming.type || '').trim();
    const matched = jira.types.find(item => item.name === typeName)
      || jira.types.find(item => typeName && item.name.includes(typeName))
      || jira.types.find(item => item.name.includes('需求')) || null;
    if (!draft.issueTypeId && matched) { draft.issueType = matched.name; draft.issueTypeId = matched.id; }
    if (!draft.summary && incoming.summary) draft.summary = String(incoming.summary).slice(0, 250);
    if (incoming.description) draft.description = String(incoming.description).slice(0, 20000);
    const priority = String(incoming.priority || '');
    if (TICKET_PRIORITIES.includes(priority)) {
      const type = typeOf(draft);
      const allowed = fieldOf(type, 'priority')?.allowed || [];
      draft.priority = priority;
      draft.priorityName = guessPriorityName(allowed, priority) || draft.priorityName || '';
    }
    if (incoming.assignee) draft.assignee = String(incoming.assignee).slice(0, 80);
    if (incoming.parentKey && !draft.parentKey) draft.parentKey = String(incoming.parentKey).toUpperCase().slice(0, 20);
    if (Array.isArray(answer?.missing) && answer.missing.length) {
      draft.error = '';
      draft.missing = answer.missing.map(item => String(item).slice(0, 120)).slice(0, 8);
    }
  }

  function guessPriorityName(allowed, priority) {
    const patterns = {
      highest: /最高|紧急|highest|blocker/i,
      high: /高|high|major/i,
      medium: /中|medium|normal/i,
      low: /低|low|minor/i,
      lowest: /最低|lowest|trivial/i
    };
    const pattern = patterns[priority];
    return pattern ? allowed.find(name => pattern.test(name)) || '' : '';
  }

  async function createTicket() {
    const draft = currentDraft();
    if (!draft) return;
    if (draft.status === 'created') { toast('这条已经创建过了：' + draft.jiraKey); return; }
    if (!draft.summary.trim()) { toast('先给工单起个标题'); return; }
    const type = typeOf(draft);
    if (!type) { toast('先选一个工单类型'); return; }
    const button = host?.querySelector('[data-ai="ticket-create"]');
    if (button) { button.disabled = true; button.textContent = '正在提交…'; }
    try {
      const created = await call('jiraCreateIssue', {
        draft: {
          issueTypeId: type.id,
          issueType: type.name,
          summary: draft.summary,
          description: draft.description,
          priorityName: draft.priorityName || '',
          assignee: draft.assignee,
          parentKey: draft.parentKey,
          customFields: draft.customFields || {}
        },
        idempotencyKey: draft.idempotencyKey || (draft.idempotencyKey = rid('i'))
      });
      draft.status = 'created';
      draft.jiraKey = created.key;
      draft.error = '';
      draft.updatedAt = stamp();
      draft.messages = draft.messages || [];
      draft.messages.push({id: rid('m'), role: 'ai', content: `已经在 ${jira.project || 'Jira'} 建好了：${created.key}\n\n${created.summary || draft.summary}`, at: stamp()});
      touch();
      await flush();
      renderTicketList();
      renderTicketChat();
      renderTicketCard();
      toast('已创建：' + created.key);
    } catch (error) {
      draft.status = 'failed';
      draft.error = error.message;
      draft.updatedAt = stamp();
      touch();
      await flush();
      renderTicketList();
      renderTicketCard();
      toast('创建失败：' + error.message);
    } finally {
      if (button) { button.disabled = false; button.textContent = '确认创建这条工单'; }
    }
  }

  function newTicket() {
    const now = stamp();
    const draft = {
      id: rid('t'),
      status: 'draft',
      issueType: '',
      issueTypeId: '',
      summary: '',
      description: '',
      priority: 'medium',
      priorityName: '',
      assignee: '',
      parentKey: '',
      customFields: {},
      jiraKey: '',
      error: '',
      messages: [{id: rid('m'), role: 'ai', content: `好，说说要建什么单——一句话就行，缺的信息我会追问。`, at: now}],
      createdAt: now,
      updatedAt: now
    };
    store.tickets.drafts = [draft, ...(store.tickets.drafts || [])].slice(0, 120);
    runtime.draftId = draft.id;
    touch();
    renderTicketList();
    renderTicketChat();
    renderTicketCard();
    host?.querySelector('#aiTicketChat textarea')?.focus();
  }

  /* ------------------------------------------------------------ 助手设置抽屉 */
  function promptOf(kind) {
    return kind === 'clarify' ? store.clarify.prompt : kind === 'minutes' ? store.minutes.prompt : store.tickets.prompt;
  }

  function setPrompt(kind, value) {
    if (kind === 'clarify') store.clarify.prompt = value;
    if (kind === 'minutes') store.minutes.prompt = value;
    if (kind === 'ticket') store.tickets.prompt = value;
    touch();
  }

  function packsOf(kind) {
    return kind === 'clarify' ? store.clarify.packs : kind === 'minutes' ? store.minutes.packs : store.tickets.packs;
  }

  function openSettings(kind) {
    document.querySelector('.ai-drawer')?.remove();
    const label = kind === 'clarify' ? '需求澄清助手' : kind === 'minutes' ? '会议纪要助手' : '建单助手';
    const drawer = document.createElement('div');
    drawer.className = 'ai-drawer';
    drawer.innerHTML = `
<div class="ai-drawer-panel" role="dialog" aria-label="${label}设置">
  <div class="ai-drawer-head"><strong>${label} · 提示词</strong><button type="button" class="ai-mini" data-ai="drawer-close">关闭</button></div>
  <div class="ai-drawer-body">
    <div class="ai-field"><label>我的称呼 <span>问候语里怎么叫你</span></label>
      <input type="text" id="aiDisplayName" maxlength="20" value="${escapeHtml(store.displayName || '史努比')}">
    </div>
    <div class="ai-field"><label>助手提示词 <span>可以用 {{userName}} {{today}}</span></label>
      <textarea id="aiPromptText">${escapeHtml(promptOf(kind))}</textarea>
    </div>
    <div class="ai-field"><label>技能包 <span>把常讲的偏好存下来，一键换回来</span></label>
      <div class="ai-pack-row">
        <select id="aiPackSelect"><option value="">选择已保存的技能包</option>${(packsOf(kind) || []).map(pack => `<option value="${escapeHtml(pack.id)}">${escapeHtml(pack.name)}</option>`).join('')}</select>
        <button type="button" class="ai-mini" data-ai="pack-apply">套用</button>
      </div>
      <div class="ai-pack-row">
        <input type="text" id="aiPackName" maxlength="30" placeholder="给当前提示词起个名字，如「客户正式需求」">
        <button type="button" class="ai-mini" data-ai="pack-save">存为技能包</button>
      </div>
    </div>
    <p class="ai-note">程序还会追加一段改不掉的约束：不编造人名/数字/日期、信息不足写「待确认」、结论一律是草稿。这些不需要写进提示词。</p>
  </div>
  <div class="ai-drawer-foot">
    <button type="button" class="plan-btn" data-ai="prompt-reset">恢复默认</button>
    <button type="button" class="plan-btn primary" data-ai="prompt-save">保存</button>
  </div>
</div>`;
    document.body.append(drawer);
    const text = drawer.querySelector('#aiPromptText');
    drawer.addEventListener('click', event => {
      const action = event.target.closest('[data-ai]')?.dataset.ai;
      if (!action) {
        if (event.target === drawer) drawer.remove();
        return;
      }
      if (action === 'drawer-close' || action === 'prompt-save') {
        setPrompt(kind, text.value);
        const name = drawer.querySelector('#aiDisplayName').value.trim();
        store.displayName = name;
        touch();
        drawer.remove();
        if (action === 'prompt-save') { toast('已保存助手设置'); flush(); }
        return;
      }
      if (action === 'prompt-reset') {
        text.value = defaults[kind] || '';
        toast('已恢复默认提示词，记得点保存');
        return;
      }
      if (action === 'pack-apply') {
        const id = drawer.querySelector('#aiPackSelect').value;
        const pack = (packsOf(kind) || []).find(item => item.id === id);
        if (pack) { text.value = pack.text; toast('已套用技能包：' + pack.name); }
        return;
      }
      if (action === 'pack-save') {
        const name = (drawer.querySelector('#aiPackName').value || '').trim();
        if (!name) { toast('先给技能包起个名字'); drawer.querySelector('#aiPackName').focus(); return; }
        const pack = {id: rid('p'), name: name.slice(0, 30), text: text.value};
        if (kind === 'clarify') store.clarify.packs = [...(store.clarify.packs || []), pack];
        if (kind === 'minutes') store.minutes.packs = [...(store.minutes.packs || []), pack];
        if (kind === 'ticket') store.tickets.packs = [...(store.tickets.packs || []), pack];
        touch();
        toast('技能包已保存');
        drawer.remove();
        openSettings(kind);
      }
    });
  }


  /* ------------------------------------------------------------ 事件与入口 */
  async function open(nextPage, container) {
    page = nextPage;
    host = container;
    container.innerHTML = '';
    const shell = document.createElement('div');
    shell.className = 'ai-page';
    container.append(shell);
    host = shell;
    document.addEventListener('keydown', escapeClose);
    if (nextPage === 'ai-clarify') return openClarify();
    if (nextPage === 'ai-minutes') return openMinutes();
    if (nextPage === 'ai-ticket') return openTicket();
  }

  function escapeClose(event) {
    if (event.key === 'Escape') document.querySelector('.ai-drawer')?.remove();
  }

  function leave() {
    document.removeEventListener('keydown', escapeClose);
    document.querySelector('.ai-drawer')?.remove();
    stopMinutesTicker();
    host = null;
    page = '';
    return flush();
  }


  function onHostClick(event) {
    const action = event.target.closest('[data-ai]')?.dataset.ai;
    if (!action) {
      const pick = event.target.closest('[data-act-pick]');
      if (pick) {
        runtime.picks.set(pick.dataset.actPick, pick.checked);
      }
      return;
    }
    const action_ = action;
    if (action_ === 'clarify-new') { newSession(); renderClarifySessions(); renderClarifyChat(); renderClarifyCard(); host?.querySelector('#aiClarifyChat textarea')?.focus(); return; }
    if (action_ === 'clarify-open') {
      const id = event.target.closest('[data-id]')?.dataset.id;
      if (id) { store.clarify.activeId = id; runtime.demandTarget = ''; touch(); renderClarifySessions(); renderClarifyChat(); renderClarifyCard(); }
      return;
    }
    if (action_ === 'clarify-prefill') {
      const area = host?.querySelector('#aiClarifyChat textarea');
      if (area) { area.value = action2text(event); area.focus(); }
      return;
    }
    if (action_ === 'clarify-write') { writeClarifyDemand(); return; }
    if (action_ === 'clarify-copy') {
      const session = activeSession();
      if (session) copyText(clarifyMarkdown(session), '已复制澄清结论');
      return;
    }
    if (action_ === 'clarify-prompt') { openSettings('clarify'); return; }
    if (action_ === 'minutes-prompt') { openSettings('minutes'); return; }
    if (action_ === 'ticket-prompt') { openSettings('ticket'); return; }
    if (action_ === 'minutes-run') { runMinutes(); return; }
    if (action_ === 'minutes-retry') {
      const id = event.target.closest('[data-ai]')?.dataset.id;
      const record = (store.minutes.records || []).find(item => item.id === id);
      if (record) extractMinutes({raw: record.raw, title: record.title, recordId: record.id});
      return;
    }
    if (action_ === 'minutes-open') {
      const id = event.target.closest('[data-id]')?.dataset.id;
      if (id) { runtime.minutesId = id; runtime.dropArm = ''; renderMinutesHistory(); renderMinutesResult(); }
      return;
    }
    if (action_ === 'minutes-to-task') {
      const button = event.target.closest('[data-ai]');
      actionToTask(button.dataset.record, button.dataset.action);
      return;
    }
    if (action_ === 'minutes-to-demand') {
      const button = event.target.closest('[data-ai]');
      actionToDemand(button.dataset.record, button.dataset.action);
      return;
    }
    if (action_ === 'minutes-add-picked') { addPicked(); return; }
    if (action_ === 'minutes-drop') {
      const id = event.target.closest('[data-ai]')?.dataset.id;
      if (!id) return;
      if (runtime.dropArm !== id) { runtime.dropArm = id; renderMinutesResult(); return; }  // 点两次才删，不用系统弹窗
      const record = (store.minutes.records || []).find(item => item.id === id);
      runtime.dropArm = '';
      if (!record) return;
      store.minutes.records = (store.minutes.records || []).filter(item => item.id !== id);
      if (runtime.minutesId === id) runtime.minutesId = (store.minutes.records[0] || {}).id || '';
      touch();
      flush();
      renderMinutesHistory();
      renderMinutesResult();
      toast('已删除这篇纪要');
      return;
    }
    if (action_ === 'minutes-copy') {
      const record = currentRecord();
      if (record) {
        const text = ['# ' + record.title, '', '## 摘要', ...record.summary.map(item => '- ' + item), '', '## 决策', ...(record.decisions.length ? record.decisions.map(item => '- ' + item) : ['（无）']), '', '## 行动项', ...record.actions.map(action => `- ${action.what}${action.who ? '（' + action.who + '）' : ''}${action.due ? ' ' + action.due + ' 前' : ''}`)].join('\n');
        copyText(text, '已复制摘要');
      }
      return;
    }
    if (action_ === 'ticket-new') { newTicket(); return; }
    if (action_ === 'ticket-open') {
      const id = event.target.closest('[data-id]')?.dataset.id;
      if (id) { runtime.draftId = id; renderTicketList(); renderTicketChat(); renderTicketCard(); }
      return;
    }
    if (action_ === 'ticket-create') { createTicket(); return; }
    if (action_ === 'ticket-open-jira') {
      const draft = currentDraft();
      if (draft?.jiraKey) call('openIssue', {key: draft.jiraKey}).catch(error => toast(error.message));
      return;
    }
    if (action_ === 'ticket-copy-key') {
      const draft = currentDraft();
      if (draft?.jiraKey) copyText(draft.jiraKey, '已复制单号');
      return;
    }
  }

  function action2text(event) {
    return event.target.closest('[data-text]')?.dataset.text || '';
  }

  function copyText(text, message) {
    const done = () => toast(message);
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done).catch(() => fallback(text, done));
    else fallback(text, done);
  }

  function fallback(text, done) {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    try { document.execCommand('copy'); done(); } catch { toast('复制失败，请手动选择'); }
    area.remove();
  }

  document.addEventListener('click', event => {
    if (!host || !host.contains(event.target)) return;
    onHostClick(event);
  });

  // 窗口被隐藏后定时器会被节流，防抖保存要立刻落盘（和事项页同样的做法）。
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });

  return {open, leave, flush};
}
