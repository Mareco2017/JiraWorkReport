/**
 * 周报撰写页。数据来自本地已登记工时，编辑结果自动存为按周草稿；
 * 「复制表格」由主进程按同一份 report 渲染，所以页面上的按钮/提示不会进入剪贴板。
 */
import {weekRange, shiftWeek, updateCell, updateContentLine, contentLines, renderHtml, renderText} from '../../weekly.js';

const escapeText = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character]));
const fmt = value => String(Math.round(Number(value || 0) * 10) / 10);

/** 必须在点击手势内同步写入：Word 优先取 text/html，纯文本作为兜底。 */
function copyRich(html, text) {
  const handler = event => {
    event.clipboardData.setData('text/html', html);
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
  };
  document.addEventListener('copy', handler, true);
  try { return document.execCommand('copy'); } finally { document.removeEventListener('copy', handler, true); }
}

const template = `<header class="topbar">
<h1>周报撰写</h1>
<div class="weekly-range">
<button type="button" class="week-chip" data-week="current">本周</button>
<button type="button" class="week-chip" data-week="last">上周</button>
<button type="button" class="date-picker" id="weeklyPick" aria-haspopup="dialog" aria-label="选择周报周期所在日期">
<svg><use href="#calendar"/></svg><span id="weeklyRangeLabel">选择周期</span>
<svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
</button>
<button type="button" class="import" id="weeklyRegenerate"><svg><use href="#history"/></svg>重新生成</button>
</div>
</header>
<div class="weekly-meta" id="weeklyMeta"></div>
<section class="panel weekly-panel">
<div class="weekly-scroll" id="weeklyBody"></div>
<footer class="weekly-footer">
<span class="weekly-hint" id="weeklyHint"></span>
<div class="weekly-actions">
<span class="weekly-ai-state" id="weeklyAiState"></span>
<button type="button" id="weeklyPolish">AI 润色</button>
<button type="button" class="primary" id="weeklyCopy"><svg><use href="#check"/></svg>复制表格</button>
</div>
</footer>
</section>`;

let state = null;

export async function mountWeekly(context) {
  const host = context.host;
  host.innerHTML = template;
  const $ = selector => host.querySelector(selector);
  const today = () => context.getSnapshot().today;

  if (!state) state = {range: weekRange(today()), report: null, draft: false, dirty: false, timer: null, savedAt: ''};
  // 回到本页时重新取数，除非存在尚未落盘的编辑。
  if (!state.dirty) await load({});

  $('#weeklyBody').addEventListener('input', event => {
    if (event.target.id === 'weeklyNotes') {
      state.report.notes = event.target.value.slice(0, 2000);
      markDirty();
      return;
    }
    const cell = event.target.closest('[data-field]');
    if (!cell) return;
    const value = cell.innerText.replace(/\u00a0/g, ' ').replace(/\s+$/, '');
    // 单据格按「一格一条单据」编辑：敲换行会拆成两条，整行清空就删掉该条。
    if (cell.dataset.section === 'summary' && cell.dataset.field === 'content') {
      const index = Number(cell.dataset.index), line = Number(cell.dataset.item);
      const before = contentLines(state.report.summary[index]?.content || '').length;
      state.report = updateContentLine(state.report, {index, line, value});
      markDirty();
      const after = contentLines(state.report.summary[index]?.content || '').length;
      // 行数变了才重建表格，否则会打断正在输入的格子。
      if (after !== before) {
        paint();
        const target = host.querySelector('[data-section="summary"][data-index="' + index + '"][data-field="content"][data-item="' + Math.min(line, Math.max(after - 1, 0)) + '"]');
        if (target) {
          target.focus();
          const range = document.createRange();
          range.selectNodeContents(target);
          range.collapse(false);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }
      return;
    }
    state.report = updateCell(state.report, {
      section: cell.dataset.section,
      index: Number(cell.dataset.index),
      field: cell.dataset.field,
      value
    });
    markDirty();
  });
  $('#weeklyBody').addEventListener('paste', event => {
    const cell = event.target.closest('[data-field]');
    if (!cell) return;
    event.preventDefault();
    document.execCommand('insertText', false, (event.clipboardData?.getData('text/plain') || '').replace(/\r/g, ''));
  });
  $('#weeklyBody').addEventListener('click', event => {
    const button = event.target.closest('[data-row]');
    if (!button) return;
    const section = button.dataset.section || 'summary';
    const index = Number(button.dataset.index);
    const rows = state.report[section];
    const action = button.dataset.row;
    if (action === 'add') rows.push(section === 'plan' ? {item: '', expected: ''} : {title: '', content: '', status: ''});
    else if (action === 'remove') rows.splice(index, 1);
    else if (action === 'up' && index > 0) [rows[index - 1], rows[index]] = [rows[index], rows[index - 1]];
    else if (action === 'down' && index < rows.length - 1) [rows[index + 1], rows[index]] = [rows[index], rows[index + 1]];
    else return;
    markDirty();
    paint();
  });

  host.querySelectorAll('[data-week]').forEach(button => button.onclick = () => {
    state.range = button.dataset.week === 'last' ? shiftWeek(weekRange(today()), -1) : weekRange(today());
    load({}).catch(error => context.toast(error.message));
  });
  $('#weeklyPick').onclick = () => context.calendar($('#weeklyPick'), state.range.from, day => {
    state.range = weekRange(day);
    load({}).catch(error => context.toast(error.message));
  }, {max: today()});
  $('#weeklyRegenerate').onclick = async () => {
    try {
      await load({regenerate: true});
      context.toast('已按当前工时重新生成周报');
    } catch (error) { context.toast(error.message); }
  };
  $('#weeklyCopy').onclick = () => {
    try {
      // 由 report 重新渲染，页面上的按钮、提示与操作列不会进入剪贴板。
      if (!copyRich(renderHtml(state.report), renderText(state.report))) throw new Error('复制失败，请重新点击一次');
      context.toast('已复制表格，可直接粘贴到 Word 或邮件');
    } catch (error) { context.toast(error.message); }
  };
  const polish = $('#weeklyPolish');
  if (polish) {
    polish.title = '把文字交给已核验的模型服务改写，工时与日期保持原值';
    polish.onclick = async () => {
      // 未核验时先说清原因并给出直达配置的入口，而不是弹一个看不懂的报错。
      if (!state.agent?.approved) {
        context.toast(state.agent?.reason ? 'AI 润色不可用：' + state.agent.reason : 'AI 润色需要先启用 Agent');
        if (typeof context.onConfigure === 'function') context.onConfigure();
        return;
      }
      polish.disabled = true;
      polish.textContent = '润色中…';
      const hint = $('#weeklyHint');
      if (hint) { hint.classList.remove('dirty'); hint.textContent = '正在交给模型改写，通常需要 20–40 秒…'; }
      try {
        const polished = await context.call('polishWeekly', {report: state.report});
        const stats = polished?.polishStats || {changed: 0, rows: 0, missing: 0, notesFilled: false};
        state.report = polished;
        paint();
        if (!stats.changed) {
          // 模型原样返回时如实告知，不能报「已润色」骗人。
          context.toast('模型这次没有改写任何内容，表格保持不变。可以再点一次，或在「连接与配置 → 周报提示词」里写清你想要的风格。');
        } else {
          markDirty();
          const extra = [];
          if (stats.missing) extra.push('模型少返回 ' + stats.missing + ' 行，已保留原文');
          if (!stats.notesFilled) extra.push('心得为空，可再润色一次');
          context.toast('已润色 ' + stats.changed + ' 行' + (extra.length ? '（' + extra.join('；') + '）' : '') + '，可继续手工调整');
        }
      } catch (error) {
        context.toast(error.message);
      } finally {
        polish.disabled = false;
        polish.textContent = 'AI 润色';
        paintHint();
      }
    };
    polishAgent();
  }

  /** 按钮旁直接标出去向：能用就写明发给谁，不能用就说原因并给一个「去配置」。 */
  async function polishAgent() {
    const polishButton = $('#weeklyPolish'), status = $('#weeklyAiState');
    if (!polishButton) return;
    try {
      state.agent = await context.call('agentStatus', {});
    } catch (error) {
      state.agent = {configured: false, approved: false, reason: error.message};
    }
    const agent = state.agent;
    if (polishButton.textContent !== '润色中…') polishButton.textContent = agent.approved ? 'AI 润色' : 'AI 润色（需配置）';
    if (!status) return;
    status.replaceChildren();
    if (agent.approved) {
      status.className = 'weekly-ai-state ok';
      status.title = agent.source || '';
      status.textContent = '去向已核验 · ' + (agent.origin || '');
    } else {
      status.className = 'weekly-ai-state warn';
      status.title = agent.source || '';
      status.append('AI 润色不可用 · ' + (agent.reason || '原因未知'));
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'weekly-link';
      link.textContent = '去配置';
      link.onclick = () => { if (typeof context.onConfigure === 'function') context.onConfigure(); };
      status.append(link);
    }
  }
  paint();

  async function load({regenerate = false}) {
    const {from, to} = state.range;
    const result = await context.call('buildWeekly', {from, to, regenerate});
    state.report = result.report;
    state.draft = result.draft;
    state.dirty = false;
    paint();
  }

  function markDirty() {
    state.dirty = true;
    paintHint();
    clearTimeout(state.timer);
    state.timer = setTimeout(() => { save().catch(() => {}); }, 900);
  }

  async function save() {
    await context.call('saveWeekly', {from: state.range.from, to: state.range.to, report: state.report});
    state.dirty = false;
    state.draft = true;
    state.savedAt = new Date().toLocaleTimeString('zh-CN', {hour: '2-digit', minute: '2-digit'});
    paintHint();
  }

  function paintHint() {
    const hint = $('#weeklyHint');
    if (!hint) return;
    hint.classList.toggle('dirty', state.dirty);
    hint.textContent = state.dirty
      ? '有未保存的修改，稍后自动写入本地'
      : state.draft && state.savedAt
        ? '草稿已自动保存（' + state.savedAt + '）· 单元格可直接编辑'
        : '汇总按已登记工时生成 · 单元格可直接编辑';
  }

  function paint() {
    const report = state.report;
    if (!report) return;
    $('#weeklyRangeLabel').textContent = state.range.from.replace(/-/g, '/') + ' - ' + state.range.to.replace(/-/g, '/');
    document.querySelectorAll('[data-week]').forEach(button => {
      const range = button.dataset.week === 'last' ? shiftWeek(weekRange(today()), -1) : weekRange(today());
      button.classList.toggle('selected', range.from === state.range.from);
    });
    const totals = report.totals || {hours: 0, count: 0, days: []};
    $('#weeklyMeta').innerHTML = report.empty
      ? '<span class="weekly-empty">该周期没有已登记的工时记录。请先在「工时填报」登记工时，或换一个日期范围。</span>'
      : '<span class="weekly-stat"><strong>' + fmt(totals.hours) + ' h</strong></span>'
        + '<span class="weekly-stat">' + totals.count + ' 条工时 · 覆盖 ' + totals.days.length + ' 天</span>'
        + '<span class="weekly-stat">' + state.range.from + ' 至 ' + state.range.to + '</span>'
        + '<span class="weekly-tag">' + (state.draft ? '草稿' : '按工时实时生成') + '</span>';
    $('#weeklyBody').innerHTML = summaryBlock(report) + planBlock(report) + notesBlock(report);
    paintHint();
  }
}

/* -------------------------------------------------------------- 渲染 */

function cell(section, index, field, value, options = {}) {
  const span = options.span > 1 ? ' rowspan="' + options.span + '"' : '';
  const item = Number.isInteger(options.item) ? ' data-item="' + options.item + '"' : '';
  const style = options.span > 1 ? ' style="vertical-align:top"' : '';
  return '<td data-section="' + section + '" data-index="' + index + '" data-field="' + field + '"' + item + span + style + ' contenteditable="true" spellcheck="false">'
    + escapeText(value) + '</td>';
}
function ops(section, index, total, span = 1) {
  return '<td class="wk-ops"' + (span > 1 ? ' rowspan="' + span + '"' : '') + '><button type="button" data-row="up" data-section="' + section + '" data-index="' + index + '" aria-label="上移" title="上移"' + (index === 0 ? ' disabled' : '') + '>↑</button>'
    + '<button type="button" data-row="down" data-section="' + section + '" data-index="' + index + '" aria-label="下移" title="下移"' + (index === total - 1 ? ' disabled' : '') + '>↓</button>'
    + '<button type="button" data-row="remove" data-section="' + section + '" data-index="' + index + '" aria-label="删除本行" title="删除本行">×</button></td>';
}

function summaryRows(rows) {
  return rows.map((row, index) => {
    // 一条单据一行；事项与完成情况只在第一行出现，靠 rowspan 合并成一格。
    const lines = contentLines(row.content);
    if (!lines.length) lines.push('');
    const span = lines.length;
    return lines.map((line, lineIndex) => {
      const cells = [];
      if (lineIndex === 0) cells.push(cell('summary', index, 'title', row.title, {span}));
      cells.push(cell('summary', index, 'content', line, {item: lineIndex}));
      if (lineIndex === 0) cells.push(cell('summary', index, 'status', row.status, {span}));
      if (lineIndex === 0) cells.push(ops('summary', index, rows.length, span));
      return '<tr class="' + (lineIndex === 0 ? 'wk-first' : 'wk-next') + '">' + cells.join('') + '</tr>';
    }).join('');
  }).join('');
}

function summaryBlock(report) {
  const rows = report.summary || [];
  const body = rows.length
    ? summaryRows(rows)
    : '<tr><td>&nbsp;</td><td class="wk-placeholder">' + (report.empty ? '该周期没有已登记的工时' : '（暂无内容，可点击下方添加一行）') + '</td><td>&nbsp;</td><td class="wk-ops"></td></tr>';
  return '<div class="wk-block">'
    + '<div class="wk-title">一、本周工作总结Work（进度及完成情况）</div>'
    + '<table class="wk-table"><colgroup><col style="width:21%"><col style="width:37%"><col style="width:32%"><col style="width:10%"></colgroup>'
    + '<thead><tr><th>事项</th><th>主要工作内容</th><th>完成情况说明</th><th class="wk-ops-head">操作</th></tr></thead>'
    + '<tbody>' + body + '</tbody></table>'
    + '<button type="button" class="wk-add" data-row="add" data-section="summary">＋ 添加一行</button>'
    + '</div>';
}

function planBlock(report) {
  const rows = report.plan || [];
  const body = rows.length
    ? rows.map((row, index) => '<tr>' + cell('plan', index, 'item', row.item) + cell('plan', index, 'expected', row.expected) + ops('plan', index, rows.length) + '</tr>').join('')
    : '<tr><td>&nbsp;</td><td class="wk-placeholder">填写下周重点工作</td><td class="wk-ops"></td></tr>';
  return '<div class="wk-block">'
    + '<div class="wk-title">二、下周工作计划 plan</div>'
    + '<table class="wk-table"><colgroup><col style="width:45%"><col style="width:45%"><col style="width:10%"></colgroup>'
    + '<thead><tr><th>重点工作事项</th><th>预计完成情况</th><th class="wk-ops-head">操作</th></tr></thead>'
    + '<tbody>' + body + '</tbody></table>'
    + '<button type="button" class="wk-add" data-row="add" data-section="plan">＋ 添加一行</button>'
    + '</div>';
}

function notesBlock(report) {
  return '<div class="wk-block">'
    + '<div class="wk-title">三、工作心得总结/建议/所需资源：</div>'
    + '<textarea class="wk-notes" id="weeklyNotes" aria-label="工作心得总结、建议与所需资源" placeholder="写本周的沉淀、需要协调的资源或对流程的建议">'
    + escapeText(report.notes || '') + '</textarea>'
    + '</div>';
}
