// 全局空状态：一个组件，所有「这里没有内容」的地方都长同一个样子。
// 结构固定为 图标 + 一句话标题 + 一句提示 + 可选操作按钮，避免各处自己拼 HTML。
const ICONS = new Set([
  'grid', 'check', 'folder', 'gantt', 'history', 'weekly', 'search',
  'calendar', 'clock', 'list', 'settings', 'batch', 'pin', 'dock', 'play', 'logo'
])

export function emptyState({
  icon = 'grid',
  title = '',
  hint = '',
  action = '',
  extra = '',
  plain = false,
  fill = false
} = {}) {
  const name = ICONS.has(icon) ? icon : 'grid'
  const className = ['empty-state', plain ? 'is-plain' : '', fill ? 'is-fill' : '']
    .filter(Boolean)
    .join(' ')
  return `<div class="${className}">`
    + `<span class="empty-state-icon" aria-hidden="true"><svg><use href="#${name}"/></svg></span>`
    + (title ? `<p class="empty-state-title">${title}</p>` : '')
    + (hint ? `<p class="empty-state-hint">${hint}</p>` : '')
    + (action ? `<div class="empty-state-actions">${action}</div>` : '')
    + extra
    + '</div>'
}

// 表格单元格里的迷你版本：不能撑高行，所以只做一行文字 + 小图标。
export function emptyInline(text, icon = 'clock') {
  const name = ICONS.has(icon) ? icon : 'clock'
  return `<span class="empty-inline"><svg><use href="#${name}"/></svg>${text}</span>`
}
