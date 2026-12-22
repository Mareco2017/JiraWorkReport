// 供应商及模型列表页 + 供应商编辑独立页（含选择模型弹窗、自定义下拉框、上下文预设组合框与新输入密钥显隐切换）

const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const FORMAT_OPTIONS = [
  { value: 'openai-chat-completions', label: 'OpenAI Chat Completions', sub: '/chat/completions' },
  { value: 'openai-responses', label: 'OpenAI Responses', sub: '/responses' }
];
const CONTEXT_PRESETS = [
  { value: '32768', label: '32K', sub: '32,768' },
  { value: '65536', label: '64K', sub: '65,536' },
  { value: '131072', label: '128K', sub: '131,072' },
  { value: '200000', label: '200K', sub: '200,000' },
  { value: '', label: '不限', sub: '留空不限制' }
];
const THINKING_OPTIONS = [
  { value: 'default', label: '默认' },
  { value: 'none', label: '关闭' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' }
];

const formatLabel = value => FORMAT_OPTIONS.find(o => o.value === value)?.label || value;
const avatarText = name => {
  const trimmed = String(name || '').trim();
  if (!trimmed) return '+';
  return trimmed.slice(0, 1).toUpperCase();
};
const displayUrl = url => String(url || '').replace(/^https?:\/\//i, '');

/** 挂载「供应商及模型」独立子页；所有密钥仅在用户输入当次暂存内存，保存或切页即清空。 */
export function mountProvidersView({ pane, call, refresh, getSnapshot, onStatusChange }) {
  let view = 'list'; // 'list' | 'create' | 'edit' | 'view'
  let editingId = null;
  let draft = null;
  let apiKeyInput = '';
  let apiKeyVisible = false;
  let confirmReuseKey = false;
  let showUrlWarn = false;
  let saving = false;
  let fetching = false;
  let fetchError = '';
  let formError = '';
  let fieldErrors = {};
  let modelFeedback = new Map(); // idx -> { tone: 'ok' | 'err' | 'busy', text: string }
  let pendingDeleteProvider = null;
  let pendingDeleteModelIdx = null;

  let picker = null; // { catalog: string[], selected: Set<string>, search: string, onlyChecked: boolean, refreshing: boolean }

  // 通用浮动菜单管理（确保离开页面时完整销毁）
  let activeMenu = null;
  let activeMenuAnchor = null;
  let activeMenuOwner = null;

  function closeMenu(restoreFocus = false) {
    if (activeMenu && activeMenu.parentNode) activeMenu.parentNode.removeChild(activeMenu);
    if (activeMenuOwner) {
      activeMenuOwner.classList.remove('open');
      const trigger = activeMenuOwner.querySelector('[aria-expanded]');
      if (trigger) trigger.setAttribute('aria-expanded', 'false');
    }
    if (restoreFocus && activeMenuAnchor) activeMenuAnchor.focus();
    activeMenu = null;
    activeMenuAnchor = null;
    activeMenuOwner = null;
  }

  function openMenu(ownerEl, anchorEl, options, currentVal, onSelect, { minWidth } = {}) {
    if (activeMenuAnchor === anchorEl && activeMenu) {
      closeMenu(false);
      return;
    }
    closeMenu(false);
    const menu = document.createElement('div');
    menu.className = 'ui-select-menu';
    menu.setAttribute('role', 'listbox');
    let activeIdx = Math.max(0, options.findIndex(o => o.value === currentVal));

    options.forEach((opt, idx) => {
      const isSel = opt.value === currentVal;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ui-select-option' + (isSel ? ' is-selected' : '') + (idx === activeIdx ? ' is-active' : '');
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(isSel));
      btn.innerHTML =
        `<span class="ui-select-option-main">` +
        `<span class="ui-select-option-title">${esc(opt.label)}</span>` +
        (opt.sub ? `<span class="ui-select-option-sub">${esc(opt.sub)}</span>` : '') +
        `</span>` +
        (isSel ? `<svg class="ui-select-check" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>` : '');
      btn.addEventListener('mouseenter', () => {
        menu.querySelectorAll('.ui-select-option').forEach((n, i) => n.classList.toggle('is-active', i === idx));
        activeIdx = idx;
      });
      btn.addEventListener('click', e => {
        e.stopPropagation();
        onSelect(opt.value);
        closeMenu(true);
      });
      menu.append(btn);
    });

    document.body.append(menu);
    const rect = anchorEl.getBoundingClientRect();
    const width = Math.max(minWidth || rect.width, menu.offsetWidth);
    menu.style.width = width + 'px';
    const menuH = menu.offsetHeight;
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
    const spaceBelow = window.innerHeight - rect.bottom - 8;
    const top = spaceBelow >= menuH || spaceBelow >= rect.top - 8 ? rect.bottom + 5 : Math.max(8, rect.top - menuH - 5);
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';

    ownerEl.classList.add('open');
    const trigger = ownerEl.querySelector('[aria-expanded]');
    if (trigger) trigger.setAttribute('aria-expanded', 'true');
    activeMenu = menu;
    activeMenuAnchor = anchorEl;
    activeMenuOwner = ownerEl;

    const initialItems = menu.querySelectorAll('.ui-select-option');
    if (initialItems[activeIdx]) initialItems[activeIdx].focus();

    menu.addEventListener('keydown', e => {
      const items = menu.querySelectorAll('.ui-select-option');
      if (!items.length) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        activeIdx = (activeIdx + 1) % items.length;
        items.forEach((n, i) => n.classList.toggle('is-active', i === activeIdx));
        items[activeIdx].focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        activeIdx = (activeIdx - 1 + items.length) % items.length;
        items.forEach((n, i) => n.classList.toggle('is-active', i === activeIdx));
        items[activeIdx].focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu(true);
      }
    });
  }

  const onDocClick = e => {
    if (!activeMenu) return;
    if (activeMenu.contains(e.target) || (activeMenuOwner && activeMenuOwner.contains(e.target))) return;
    closeMenu(false);
  };
  const onDocKeydown = e => {
    if (e.key === 'Escape' && activeMenu) closeMenu(true);
  };
  const onWinResize = () => closeMenu(false);
  const onScrollClose = e => {
    if (activeMenu && !activeMenu.contains(e.target)) closeMenu(false);
  };
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKeydown);
  window.addEventListener('resize', onWinResize);
  pane.addEventListener('scroll', onScrollClose, true);

  function aiState() {
    const ai = getSnapshot()?.config?.ai;
    return {
      providers: Array.isArray(ai?.providers) ? ai.providers : [],
      defaultModel: ai?.defaultModel || null
    };
  }

  function resetEditorState() {
    apiKeyInput = '';
    apiKeyVisible = false;
    confirmReuseKey = false;
    showUrlWarn = false;
    saving = false;
    fetching = false;
    fetchError = '';
    formError = '';
    fieldErrors = {};
    modelFeedback = new Map();
    pendingDeleteModelIdx = null;
    picker = null;
  }

  function openList() {
    closeMenu(false);
    view = 'list';
    editingId = null;
    draft = null;
    resetEditorState();
    onStatusChange?.();
    render();
  }

  function openCreate() {
    closeMenu(false);
    view = 'create';
    editingId = null;
    draft = {
      name: '',
      format: 'openai-chat-completions',
      baseUrl: '',
      hasApiKey: false,
      models: []
    };
    resetEditorState();
    render();
  }

  function openExisting(providerId, mode) {
    closeMenu(false);
    const { providers, defaultModel } = aiState();
    const found = providers.find(p => p.id === providerId);
    if (!found) { openList(); return; }
    view = mode; // 'edit' | 'view'
    editingId = found.id;
    draft = {
      id: found.id,
      name: found.name,
      format: found.format,
      baseUrl: found.baseUrl,
      hasApiKey: Boolean(found.hasApiKey),
      models: (found.models || []).map(m => ({
        id: m.id,
        contextWindow: m.contextWindow ?? '',
        thinkingLevel: m.thinkingLevel || 'default',
        isDefault: Boolean(defaultModel && defaultModel.providerId === found.id && defaultModel.modelId === m.id)
      }))
    };
    resetEditorState();
    render();
  }

  function render() {
    closeMenu(false);
    if (view === 'list') renderList();
    else renderEditor();
  }

  function renderList() {
    const { providers, defaultModel } = aiState();
    const defaultProvider = defaultModel ? providers.find(p => p.id === defaultModel.providerId) : null;
    const hasDefault = Boolean(defaultProvider && (defaultProvider.models || []).some(m => m.id === defaultModel.modelId));
    const badgeClass = !providers.length ? '' : (hasDefault ? 'ready' : 'warn');
    const badgeText = !providers.length ? '未配置' : (hasDefault ? '已就绪' : '未设置默认模型');

    pane.innerHTML =
      `<header class="topbar">` +
        `<div class="topbar-left"><h2>供应商及模型</h2><span class="setting-badge ${badgeClass}" id="aiPageBadge">${badgeText}</span></div>` +
        `<button class="setting-button setting-primary" type="button" data-action="create">` +
          `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span>新增供应商</span>` +
        `</button>` +
      `</header>` +
      (providers.length && !hasDefault
        ? `<div class="warn-bar" role="status">尚未设置默认模型。请进入任一供应商编辑页，在模型列表中将一个模型设为默认。</div>`
        : '') +
      (providers.length
        ? `<div class="provider-scroll" aria-label="供应商列表"><div class="provider-list">` +
            providers.map(p => {
              const isDef = Boolean(hasDefault && defaultModel.providerId === p.id);
              const defModelId = isDef ? defaultModel.modelId : '';
              return (
                `<article class="provider-card${isDef ? ' is-default' : ' is-neutral'}" data-provider-id="${esc(p.id)}">` +
                  `<div class="provider-avatar" aria-hidden="true">${esc(avatarText(p.name))}</div>` +
                  `<div class="provider-main">` +
                    `<div class="provider-title-row">` +
                      `<span class="provider-name">${esc(p.name)}</span>` +
                      (isDef ? `<span class="default-pill">默认</span>` : '') +
                    `</div>` +
                    `<span class="provider-url" title="${esc(p.baseUrl)}">${esc(displayUrl(p.baseUrl))}</span>` +
                  `</div>` +
                  (isDef ? `<span class="provider-default-model">默认模型：<strong>${esc(defModelId)}</strong></span>` : '') +
                  `<div class="provider-actions">` +
                    `<button class="compact-btn" type="button" data-open-mode="view">查看</button>` +
                    `<button class="compact-btn" type="button" data-open-mode="edit">编辑</button>` +
                    `<button class="compact-btn danger-ghost" type="button" data-delete-provider="${esc(p.id)}">删除</button>` +
                  `</div>` +
                `</article>`
              );
            }).join('') +
          `</div></div>`
        : `<section class="empty-state" aria-label="暂无供应商">` +
            `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M8 10h8M8 14h5"/></svg>` +
            `<strong>尚未配置 AI 供应商</strong>` +
            `<p>添加自定义供应商并设置默认模型后，即可用于批量填报解析与工时类型建议。</p>` +
            `<button class="setting-button setting-primary" type="button" data-action="create">` +
              `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span>新增供应商</span>` +
            `</button>` +
          `</section>`) +
      renderDeleteProviderModal();

    pane.querySelectorAll('[data-action="create"]').forEach(btn => { btn.onclick = openCreate; });
    pane.querySelectorAll('.provider-card').forEach(card => {
      const id = card.getAttribute('data-provider-id');
      card.querySelector('[data-open-mode="view"]').onclick = () => openExisting(id, 'view');
      card.querySelector('[data-open-mode="edit"]').onclick = () => openExisting(id, 'edit');
      card.querySelector('[data-delete-provider]').onclick = () => {
        const target = providers.find(p => p.id === id);
        if (!target) return;
        pendingDeleteProvider = {
          id: target.id,
          name: target.name,
          isDefault: Boolean(hasDefault && defaultModel.providerId === target.id),
          defaultModelId: defaultModel?.modelId || ''
        };
        render();
      };
    });
    bindDeleteProviderModal();
  }

  function renderDeleteProviderModal() {
    if (!pendingDeleteProvider) return '';
    return (
      `<div class="modal-mask" id="delProviderMask">` +
        `<div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="deleteSupplierTitle">` +
          `<header class="confirm-head">` +
            `<h2 id="deleteSupplierTitle">删除供应商「${esc(pendingDeleteProvider.name)}」？</h2>` +
            `<button class="close-btn" type="button" id="btnDelProviderClose" aria-label="关闭"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button>` +
          `</header>` +
          `<p>删除后该供应商及其已保存的模型配置与加密密钥将一并移除，此操作无法撤销。</p>` +
          (pendingDeleteProvider.isDefault
            ? `<div class="confirm-warn">该供应商包含当前全局默认模型 <strong>${esc(pendingDeleteProvider.defaultModelId)}</strong>，删除后默认模型将被清空，需重新设置。</div>`
            : '') +
          `<footer class="confirm-foot">` +
            `<button class="setting-button" type="button" id="btnDelProviderCancel">取消</button>` +
            `<button class="setting-button setting-danger" type="button" id="btnDelProviderConfirm">确认删除</button>` +
          `</footer>` +
        `</div>` +
      `</div>`
    );
  }

  function bindDeleteProviderModal() {
    if (!pendingDeleteProvider) return;
    const close = () => { pendingDeleteProvider = null; render(); };
    pane.querySelector('#btnDelProviderClose').onclick = close;
    pane.querySelector('#btnDelProviderCancel').onclick = close;
    pane.querySelector('#btnDelProviderConfirm').onclick = async () => {
      const targetId = pendingDeleteProvider.id;
      const btn = pane.querySelector('#btnDelProviderConfirm');
      btn.disabled = true;
      try {
        await call('aiDeleteProvider', { providerId: targetId });
        await refresh();
        pendingDeleteProvider = null;
        onStatusChange?.();
        render();
      } catch (err) {
        pendingDeleteProvider = null;
        formError = err.message;
        render();
      }
    };
  }

  function renderEditor() {
    const readOnly = view === 'view';
    const isCreate = view === 'create';
    const title = isCreate ? '新增供应商' : (readOnly ? `查看 ${draft.name}` : `编辑 ${draft.name}`);
    const keyPlaceholder = isCreate
      ? '填写 API Key（本机/内网 HTTP 可留空）'
      : (readOnly ? (draft.hasApiKey ? '已加密保存' : '未配置密钥') : '留空表示沿用已保存的密钥');
    const canToggleKey = !readOnly && apiKeyInput.length > 0;
    const keyToggleTitle = canToggleKey
      ? (apiKeyVisible ? '隐藏 API Key' : '显示 API Key')
      : (isCreate ? '输入 API Key 后可切换显示' : '已加密保存的密钥不支持回显，输入新密钥后可切换显示');
    const keyRequired = !readOnly && String(draft.baseUrl || '').trim().toLowerCase().startsWith('https://') && (!draft.hasApiKey || isCreate);

    pane.innerHTML =
      `<header class="topbar">` +
        `<div class="topbar-left">` +
          `<button class="back-btn" type="button" id="btnEditorBack" aria-label="返回供应商列表">` +
            `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>` +
          `</button>` +
          `<h2 id="editorPageTitle">${esc(title)}</h2>` +
          (!isCreate ? `<span class="topbar-protocol" id="editorProtocol">${esc(formatLabel(draft.format))}</span>` : '') +
        `</div>` +
        `<div class="topbar-actions">` +
          (readOnly
            ? `<button class="setting-button setting-primary" type="button" id="btnSwitchEdit">编辑</button>`
            : `<button class="setting-button" type="button" id="btnEditorCancel">取消</button>` +
              `<button class="setting-button setting-primary" type="button" id="btnEditorSave"${saving ? ' disabled' : ''}>${saving ? '保存中…' : '保存'}</button>`) +
        `</div>` +
      `</header>` +
      `<div class="editor-scroll">` +
        `<form class="editor-form" id="providerEditorForm" novalidate>` +
          (formError ? `<div class="notice-bar danger" role="alert">${esc(formError)}</div>` : '') +
          `<div class="form-row-2">` +
            `<div class="field">` +
              `<label for="providerName">名称 <span class="req">*</span></label>` +
              `<div class="name-input-wrap">` +
                `<div class="provider-avatar" id="editorAvatar" aria-hidden="true">${esc(avatarText(draft.name))}</div>` +
                `<input class="control" id="providerName" value="${esc(draft.name)}" placeholder="如：公司内网网关"${fieldErrors.name ? ' aria-invalid="true"' : ''}${readOnly ? ' disabled' : ''} />` +
              `</div>` +
              (fieldErrors.name ? `<div class="field-error">${esc(fieldErrors.name)}</div>` : '') +
            `</div>` +
            `<div class="field">` +
              `<label id="responseFormatLabel">响应格式 <span class="req">*</span></label>` +
              `<div class="ui-select" id="responseFormatSelect">` +
                `<button type="button" class="ui-select-trigger" id="responseFormatTrigger" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="responseFormatLabel responseFormatValue"${readOnly ? ' disabled' : ''}>` +
                  `<span class="ui-select-label" id="responseFormatValue">${esc(formatLabel(draft.format))}</span>` +
                  `<svg class="ui-select-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>` +
                `</button>` +
              `</div>` +
            `</div>` +
          `</div>` +

          `<div class="field">` +
            `<label for="apiUrl">API 请求地址 <span class="req">*</span></label>` +
            `<input class="control mono" id="apiUrl" value="${esc(draft.baseUrl)}" placeholder="如 https://api.example.com/v1 或 http://localhost:11434/v1" autocomplete="off"${fieldErrors.baseUrl ? ' aria-invalid="true"' : ''}${readOnly ? ' disabled' : ''} />` +
            (fieldErrors.baseUrl ? `<div class="field-error">${esc(fieldErrors.baseUrl)}</div>` : '') +
          `</div>` +

          `<div class="field">` +
            `<label for="apiKey">API Key ${keyRequired ? '<span class="req" id="apiKeyReq">*</span>' : ''}</label>` +
            `<div class="key-input-wrap">` +
              `<input class="control" id="apiKey" type="${apiKeyVisible ? 'text' : 'password'}" value="${esc(apiKeyInput)}" autocomplete="new-password" placeholder="${esc(keyPlaceholder)}"${fieldErrors.apiKey ? ' aria-invalid="true"' : ''}${readOnly ? ' disabled' : ''} />` +
              `<button type="button" class="key-toggle-btn" id="btnToggleKey" aria-label="${esc(keyToggleTitle)}" aria-pressed="${String(apiKeyVisible)}" title="${esc(keyToggleTitle)}"${canToggleKey ? '' : ' disabled'}>` +
                (apiKeyVisible
                  ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68M6.61 6.61A13.52 13.52 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61M2 2l20 20"/></svg>`
                  : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`) +
              `</button>` +
            `</div>` +
            (fieldErrors.apiKey ? `<div class="field-error">${esc(fieldErrors.apiKey)}</div>` : '') +
          `</div>` +

          `<div class="url-warn-box" id="urlWarnBox"${showUrlWarn ? '' : ' hidden'}>` +
            `<div>检测到请求地址已变更且未填写新的 API Key。为避免原密钥误发到新地址，请填写新地址对应的 API Key 或显式确认沿用。</div>` +
            `<label class="url-warn-check">` +
              `<input type="checkbox" class="picker-checkbox" id="confirmReuseKey"${confirmReuseKey ? ' checked' : ''} />` +
              `<span>确认沿用原已保存的 API Key</span>` +
            `</label>` +
          `</div>` +

          `<section class="models-section" aria-label="模型列表">` +
            `<div class="models-head">` +
              `<h2>模型列表</h2>` +
              (!readOnly
                ? `<div class="models-head-actions">` +
                    `<button class="setting-button" type="button" id="btnFetchModels"${fetching ? ' disabled' : ''}>` +
                      `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>` +
                      `<span>${fetching ? '获取中…' : '获取模型列表'}</span>` +
                    `</button>` +
                    `<button class="setting-button" type="button" id="btnAddModel"${fetching ? ' disabled' : ''}>` +
                      `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg><span>手动添加</span>` +
                    `</button>` +
                  `</div>`
                : '') +
            `</div>` +
            (fetchError
              ? `<div class="notice-bar" role="alert"><span>${esc(fetchError)}</span><button class="quiet-link" type="button" id="btnQuickManualAdd">改用手动添加</button></div>`
              : '') +
            (draft.models.length
              ? `<div class="model-table-head"><span>模型 ID</span><span>上下文窗口</span><span>思考等级</span><span>默认</span><span>测试</span><span></span></div>` +
                `<div class="model-rows">` +
                  draft.models.map((m, idx) => renderModelRow(m, idx, readOnly)).join('') +
                `</div>`
              : `<div class="model-empty">尚未添加模型，请点击上方「获取模型列表」或「手动添加」。</div>`) +
          `</section>` +
        `</form>` +
      `</div>` +
      renderPickerModal() +
      renderDeleteModelModal();

    bindEditorEvents(readOnly);
  }

  function renderModelRow(m, idx, readOnly) {
    const disAttr = readOnly ? ' disabled' : '';
    const fb = modelFeedback.get(idx);
    const thinkLabel = THINKING_OPTIONS.find(t => t.value === m.thinkingLevel)?.label || '默认';
    const isTesting = fb?.tone === 'busy';
    return (
      `<div class="model-row-wrap">` +
        `<div class="model-edit-row${m.isDefault ? ' is-default' : ''}" data-idx="${idx}">` +
          `<div class="model-field field-id"><span class="model-field-label">模型 ID</span>` +
            `<input class="control mono" type="text" value="${esc(m.id)}" placeholder="输入模型 ID" aria-label="模型 ID" data-field="id"${fb?.field === 'id' ? ' aria-invalid="true"' : ''}${disAttr} /></div>` +
          `<div class="model-field"><span class="model-field-label">上下文窗口</span>` +
            `<div class="ctx-combo" data-ctx-wrap>` +
              `<input class="control" type="text" value="${esc(m.contextWindow)}" placeholder="不限" aria-label="上下文窗口" data-field="context"${fb?.field === 'context' ? ' aria-invalid="true"' : ''}${disAttr} />` +
              `<button type="button" class="ctx-combo-btn" aria-label="选择上下文预设" aria-haspopup="listbox" aria-expanded="false" data-action="ctx-preset"${disAttr}>` +
                `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>` +
              `</button>` +
            `</div></div>` +
          `<div class="model-field"><span class="model-field-label">思考等级</span>` +
            `<div class="ui-select" data-thinking-wrap>` +
              `<button type="button" class="ui-select-trigger" aria-label="思考等级" aria-haspopup="listbox" aria-expanded="false" data-field="thinking"${disAttr}>` +
                `<span class="ui-select-label">${esc(thinkLabel)}</span>` +
                `<svg class="ui-select-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>` +
              `</button>` +
            `</div></div>` +
          `<button type="button" class="compact-btn${m.isDefault ? ' is-default-btn' : ''}" data-action="default"${readOnly && !m.isDefault ? ' disabled' : ''}>${m.isDefault ? '默认' : '设为默认'}</button>` +
          `<button type="button" class="compact-btn" data-action="test"${readOnly || isTesting ? ' disabled' : ''}>${isTesting ? '测试中…' : '测试'}</button>` +
          `<button type="button" class="icon-delete" aria-label="删除模型" title="删除模型" data-action="remove"${disAttr}>` +
            `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/></svg>` +
          `</button>` +
        `</div>` +
        (fb?.text ? `<div class="model-row-feedback ${fb.tone === 'ok' ? 'ok' : (fb.tone === 'err' ? 'err' : '')}">${esc(fb.text)}</div>` : '') +
      `</div>`
    );
  }

  function renderPickerModal() {
    if (!picker) return '';
    const q = picker.search.trim().toLowerCase();
    const filtered = picker.catalog.filter(id => {
      if (picker.onlyChecked && !picker.selected.has(id)) return false;
      if (q && !id.toLowerCase().includes(q)) return false;
      return true;
    });
    const addedSet = new Set(draft.models.map(m => String(m.id || '').trim()).filter(Boolean));
    return (
      `<div class="modal-mask" id="pickerMask">` +
        `<div class="picker-dialog" role="dialog" aria-modal="true" aria-labelledby="pickerTitle">` +
          `<div class="picker-head">` +
            `<div><h2 id="pickerTitle">选择模型</h2><p>勾选的模型会加入列表，取消勾选会从列表中移除。</p></div>` +
            `<button class="picker-refresh${picker.refreshing ? ' is-spinning' : ''}" type="button" id="pickerRefresh" aria-label="刷新模型列表" title="刷新模型列表"${picker.refreshing ? ' disabled' : ''}>` +
              `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>` +
            `</button>` +
          `</div>` +
          `<div class="picker-controls">` +
            `<div class="picker-toolbar">` +
              `<div class="picker-search">` +
                `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>` +
                `<input type="search" id="pickerSearch" value="${esc(picker.search)}" placeholder="搜索模型..." aria-label="搜索模型" />` +
              `</div>` +
              `<button class="picker-link" type="button" id="pickerSelectAll">全选</button>` +
              `<button class="picker-link" type="button" id="pickerClearAll">全不选</button>` +
            `</div>` +
            `<div class="picker-meta">` +
              `<span id="pickerStats">已选 ${picker.selected.size} / 共 ${picker.catalog.length}</span>` +
              `<label class="picker-only"><input type="checkbox" class="picker-checkbox" id="pickerOnlyChecked"${picker.onlyChecked ? ' checked' : ''} /><span>只看已选</span></label>` +
            `</div>` +
          `</div>` +
          `<div class="picker-list" id="pickerList">` +
            (filtered.length
              ? filtered.map(id => {
                  const checked = picker.selected.has(id);
                  return (
                    `<label class="picker-item${checked ? ' checked' : ''}">` +
                      `<input type="checkbox" class="picker-checkbox" data-model="${esc(id)}"${checked ? ' checked' : ''} />` +
                      `<span class="picker-model-id">${esc(id)}</span>` +
                      (addedSet.has(id) ? `<span class="picker-model-tag">已添加</span>` : '') +
                    `</label>`
                  );
                }).join('')
              : `<div class="picker-empty">未找到匹配的模型。</div>`) +
          `</div>` +
          `<div class="picker-foot">` +
            `<button class="setting-button" type="button" id="pickerCancel">取消</button>` +
            `<button class="setting-button setting-primary" type="button" id="pickerApply">应用</button>` +
          `</div>` +
        `</div>` +
      `</div>`
    );
  }

  function renderDeleteModelModal() {
    if (pendingDeleteModelIdx === null) return '';
    const target = draft.models[pendingDeleteModelIdx];
    if (!target) return '';
    return (
      `<div class="modal-mask" id="delModelMask">` +
        `<div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="deleteModelTitle">` +
          `<header class="confirm-head">` +
            `<h2 id="deleteModelTitle">移除模型「${esc(target.id || '未命名')}」？</h2>` +
            `<button class="close-btn" type="button" id="btnDelModelClose" aria-label="关闭"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button>` +
          `</header>` +
          `<p>移除后该模型将从当前供应商列表中删除。</p>` +
          (target.isDefault
            ? `<div class="confirm-warn"><strong>${esc(target.id || '未命名')}</strong> 是当前全局默认模型，保存后默认模型将被清空，需重新选择。</div>`
            : '') +
          `<footer class="confirm-foot">` +
            `<button class="setting-button" type="button" id="btnDelModelCancel">取消</button>` +
            `<button class="setting-button setting-danger" type="button" id="btnDelModelConfirm">确认移除</button>` +
          `</footer>` +
        `</div>` +
      `</div>`
    );
  }

  function bindEditorEvents(readOnly) {
    pane.querySelector('#btnEditorBack').onclick = openList;
    if (readOnly) {
      pane.querySelector('#btnSwitchEdit').onclick = () => openExisting(editingId, 'edit');
      return;
    }

    pane.querySelector('#btnEditorCancel').onclick = openList;
    pane.querySelector('#btnEditorSave').onclick = saveProvider;
    pane.querySelector('#providerEditorForm').onsubmit = e => { e.preventDefault(); saveProvider(); };

    const nameEl = pane.querySelector('#providerName');
    const avatarEl = pane.querySelector('#editorAvatar');
    nameEl.addEventListener('input', e => {
      draft.name = e.target.value;
      avatarEl.textContent = avatarText(draft.name);
      if (fieldErrors.name) { delete fieldErrors.name; e.target.removeAttribute('aria-invalid'); }
    });

    const formatSelect = pane.querySelector('#responseFormatSelect');
    const formatTrigger = pane.querySelector('#responseFormatTrigger');
    const formatValEl = pane.querySelector('#responseFormatValue');
    formatTrigger.onclick = () => {
      openMenu(formatSelect, formatTrigger, FORMAT_OPTIONS, draft.format, val => {
        draft.format = val;
        formatValEl.textContent = formatLabel(val);
        const proto = pane.querySelector('#editorProtocol');
        if (proto) proto.textContent = formatLabel(val);
      });
    };

    const urlEl = pane.querySelector('#apiUrl');
    urlEl.addEventListener('input', e => {
      draft.baseUrl = e.target.value;
      if (fieldErrors.baseUrl) { delete fieldErrors.baseUrl; e.target.removeAttribute('aria-invalid'); }
    });

    const keyEl = pane.querySelector('#apiKey');
    const toggleBtn = pane.querySelector('#btnToggleKey');
    keyEl.addEventListener('input', e => {
      apiKeyInput = e.target.value;
      if (fieldErrors.apiKey) { delete fieldErrors.apiKey; e.target.removeAttribute('aria-invalid'); }
      const hasVal = apiKeyInput.length > 0;
      toggleBtn.disabled = !hasVal;
      if (!hasVal) {
        apiKeyVisible = false;
        keyEl.type = 'password';
        toggleBtn.setAttribute('aria-pressed', 'false');
        toggleBtn.title = view === 'create' ? '输入 API Key 后可切换显示' : '已加密保存的密钥不支持回显，输入新密钥后可切换显示';
        toggleBtn.setAttribute('aria-label', toggleBtn.title);
      } else {
        toggleBtn.title = apiKeyVisible ? '隐藏 API Key' : '显示 API Key';
        toggleBtn.setAttribute('aria-label', toggleBtn.title);
      }
      if (hasVal && showUrlWarn) {
        showUrlWarn = false;
        pane.querySelector('#urlWarnBox').hidden = true;
      }
    });
    toggleBtn.onclick = () => {
      if (toggleBtn.disabled) return;
      apiKeyVisible = !apiKeyVisible;
      keyEl.type = apiKeyVisible ? 'text' : 'password';
      toggleBtn.setAttribute('aria-pressed', String(apiKeyVisible));
      toggleBtn.title = apiKeyVisible ? '隐藏 API Key' : '显示 API Key';
      toggleBtn.setAttribute('aria-label', toggleBtn.title);
      toggleBtn.innerHTML = apiKeyVisible
        ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68M6.61 6.61A13.52 13.52 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61M2 2l20 20"/></svg>`
        : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`;
      keyEl.focus();
    };

    const reuseEl = pane.querySelector('#confirmReuseKey');
    if (reuseEl) {
      reuseEl.addEventListener('change', e => { confirmReuseKey = e.target.checked; });
    }

    const fetchBtn = pane.querySelector('#btnFetchModels');
    if (fetchBtn) fetchBtn.onclick = () => fetchModels(false);
    const addBtn = pane.querySelector('#btnAddModel');
    if (addBtn) addBtn.onclick = () => {
      draft.models.push({ id: '', contextWindow: '', thinkingLevel: 'default', isDefault: false });
      render();
      const inputs = pane.querySelectorAll('.model-edit-row [data-field="id"]');
      inputs[inputs.length - 1]?.focus();
    };
    const quickManual = pane.querySelector('#btnQuickManualAdd');
    if (quickManual) quickManual.onclick = () => {
      fetchError = '';
      draft.models.push({ id: '', contextWindow: '', thinkingLevel: 'default', isDefault: false });
      render();
      const inputs = pane.querySelectorAll('.model-edit-row [data-field="id"]');
      inputs[inputs.length - 1]?.focus();
    };

    pane.querySelectorAll('.model-edit-row').forEach(row => {
      const idx = Number(row.getAttribute('data-idx'));
      const idInput = row.querySelector('[data-field="id"]');
      const ctxInput = row.querySelector('[data-field="context"]');
      const ctxWrap = row.querySelector('[data-ctx-wrap]');
      const ctxBtn = row.querySelector('[data-action="ctx-preset"]');
      const thinkWrap = row.querySelector('[data-thinking-wrap]');
      const thinkBtn = row.querySelector('[data-field="thinking"]');

      idInput.addEventListener('input', e => { draft.models[idx].id = e.target.value; modelFeedback.delete(idx); });
      ctxInput.addEventListener('input', e => { draft.models[idx].contextWindow = e.target.value; modelFeedback.delete(idx); });
      ctxBtn.onclick = () => {
        openMenu(ctxWrap, ctxInput, CONTEXT_PRESETS, String(ctxInput.value ?? '').trim(), val => {
          draft.models[idx].contextWindow = val;
          ctxInput.value = val;
          ctxInput.removeAttribute('aria-invalid');
          modelFeedback.delete(idx);
        }, { minWidth: 146 });
      };
      thinkBtn.onclick = () => {
        openMenu(thinkWrap, thinkBtn, THINKING_OPTIONS, draft.models[idx].thinkingLevel, val => {
          draft.models[idx].thinkingLevel = val;
          thinkBtn.querySelector('.ui-select-label').textContent = THINKING_OPTIONS.find(t => t.value === val)?.label || '默认';
        });
      };
      row.querySelector('[data-action="default"]').onclick = () => {
        draft.models.forEach((m, i) => { m.isDefault = i === idx; });
        render();
      };
      row.querySelector('[data-action="test"]').onclick = () => testModel(idx);
      row.querySelector('[data-action="remove"]').onclick = () => {
        if (draft.models[idx].isDefault) {
          pendingDeleteModelIdx = idx;
          render();
        } else {
          draft.models.splice(idx, 1);
          modelFeedback.clear();
          render();
        }
      };
    });

    if (picker) bindPickerEvents();
    if (pendingDeleteModelIdx !== null) {
      const closeDel = () => { pendingDeleteModelIdx = null; render(); };
      pane.querySelector('#btnDelModelClose').onclick = closeDel;
      pane.querySelector('#btnDelModelCancel').onclick = closeDel;
      pane.querySelector('#btnDelModelConfirm').onclick = () => {
        draft.models.splice(pendingDeleteModelIdx, 1);
        pendingDeleteModelIdx = null;
        modelFeedback.clear();
        render();
      };
    }
  }

  function bindPickerEvents() {
    pane.querySelector('#pickerRefresh').onclick = () => fetchModels(true);
    const searchEl = pane.querySelector('#pickerSearch');
    searchEl.addEventListener('input', e => {
      picker.search = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const next = pane.querySelector('#pickerSearch');
      if (next) { next.focus(); next.setSelectionRange(pos, pos); }
    });
    pane.querySelector('#pickerOnlyChecked').addEventListener('change', e => {
      picker.onlyChecked = e.target.checked;
      render();
    });
    pane.querySelector('#pickerSelectAll').onclick = () => {
      picker.catalog.forEach(id => picker.selected.add(id));
      render();
    };
    pane.querySelector('#pickerClearAll').onclick = () => {
      picker.selected.clear();
      render();
    };
    pane.querySelectorAll('#pickerList .picker-checkbox').forEach(box => {
      box.addEventListener('change', () => {
        const id = box.getAttribute('data-model');
        if (box.checked) picker.selected.add(id);
        else picker.selected.delete(id);
        render();
      });
    });
    pane.querySelector('#pickerCancel').onclick = () => { picker = null; render(); };
    pane.querySelector('#pickerApply').onclick = () => {
      // 合并契约：仅增删本次拉取到的远端目录内的选项，保留用户手动添加且远端未返回的本地模型及已有参数
      const catalogSet = new Set(picker.catalog);
      const existingById = new Map();
      for (const m of draft.models) {
        const id = String(m.id || '').trim();
        if (id) existingById.set(id, m);
      }
      const nextModels = [];
      for (const m of draft.models) {
        const id = String(m.id || '').trim();
        if (!id || !catalogSet.has(id) || picker.selected.has(id)) {
          nextModels.push(m);
        }
      }
      for (const id of picker.catalog) {
        if (picker.selected.has(id) && !existingById.has(id)) {
          nextModels.push({ id, contextWindow: '', thinkingLevel: 'default', isDefault: false });
        }
      }
      draft.models = nextModels;
      picker = null;
      modelFeedback.clear();
      render();
    };
  }

  async function fetchModels(isRefresh) {
    if (fetching) return;
    fetchError = '';
    formError = '';
    fieldErrors = {};
    if (isRefresh && picker) picker.refreshing = true;
    else fetching = true;
    render();
    try {
      const res = await call('aiFetchModels', {
        providerId: editingId || undefined,
        baseUrl: draft.baseUrl,
        apiKey: apiKeyInput,
        confirmReuseKey
      });
      const catalog = (res.models || []).map(m => m.id);
      const existingIds = new Set(draft.models.map(m => String(m.id || '').trim()).filter(Boolean));
      const selected = new Set(catalog.filter(id => existingIds.has(id)));
      picker = { catalog, selected, search: picker?.search || '', onlyChecked: picker?.onlyChecked || false, refreshing: false };
    } catch (err) {
      if (err.code === 'MODEL_URL_CHANGED_CONFIRM_REQUIRED') {
        showUrlWarn = true;
      } else if (err.field === 'apiKey') {
        fieldErrors.apiKey = err.message;
      } else if (err.field === 'baseUrl') {
        fieldErrors.baseUrl = err.message;
      } else {
        fetchError = err.message;
      }
      if (picker) picker.refreshing = false;
    } finally {
      fetching = false;
      render();
    }
  }

  async function testModel(idx) {
    const model = draft.models[idx];
    if (!model) return;
    formError = '';
    fieldErrors = {};
    modelFeedback.set(idx, { tone: 'busy', text: '' });
    render();
    try {
      await call('aiTestModel', {
        providerId: editingId || undefined,
        baseUrl: draft.baseUrl,
        format: draft.format,
        apiKey: apiKeyInput,
        confirmReuseKey,
        model: {
          id: model.id,
          contextWindow: model.contextWindow === '' ? null : model.contextWindow,
          thinkingLevel: model.thinkingLevel
        }
      });
      modelFeedback.set(idx, { tone: 'ok', text: '连接正常，可设为默认模型。' });
    } catch (err) {
      if (err.code === 'MODEL_URL_CHANGED_CONFIRM_REQUIRED') {
        showUrlWarn = true;
        modelFeedback.delete(idx);
      } else if (err.field === 'apiKey') {
        fieldErrors.apiKey = err.message;
        modelFeedback.delete(idx);
      } else if (err.field === 'baseUrl') {
        fieldErrors.baseUrl = err.message;
        modelFeedback.delete(idx);
      } else {
        modelFeedback.set(idx, { tone: 'err', text: err.message });
      }
    } finally {
      render();
    }
  }

  async function saveProvider() {
    if (saving) return;
    formError = '';
    fieldErrors = {};
    saving = true;
    render();
    try {
      await call('aiSaveProvider', {
        provider: {
          ...(editingId ? { id: editingId } : {}),
          name: draft.name,
          format: draft.format,
          baseUrl: draft.baseUrl,
          models: draft.models.map(m => ({
            id: m.id,
            contextWindow: m.contextWindow === '' ? null : m.contextWindow,
            thinkingLevel: m.thinkingLevel,
            isDefault: Boolean(m.isDefault)
          }))
        },
        apiKey: apiKeyInput,
        confirmReuseKey
      });
      await refresh();
      openList();
    } catch (err) {
      if (err.code === 'MODEL_URL_CHANGED_CONFIRM_REQUIRED') {
        showUrlWarn = true;
      } else if (err.field === 'name' || err.field === 'baseUrl' || err.field === 'apiKey') {
        fieldErrors[err.field] = err.message;
      } else {
        formError = err.message;
      }
      saving = false;
      render();
    }
  }

  render();

  return {
    showList: openList,
    showCreate: openCreate,
    refreshView: () => render(),
    dispose() {
      closeMenu(false);
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKeydown);
      window.removeEventListener('resize', onWinResize);
      pane.removeEventListener('scroll', onScrollClose, true);
    }
  };
}
