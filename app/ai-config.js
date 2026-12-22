// 自定义 AI 供应商与模型的纯规则层：无磁盘 I/O、无网络请求、无凭据访问。

export const RESPONSE_FORMATS = ['openai-chat-completions', 'openai-responses'];
export const THINKING_LEVELS = ['default', 'none', 'low', 'medium', 'high'];
export const MIN_CONTEXT_WINDOW = 1024;
export const CONTEXT_FRAME_OVERHEAD = 256;

const WIDE_CHAR_RE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/;
const INTRANET_SUFFIXES = ['.local', '.internal', '.lan', '.home.arpa'];

function configError(message, field) {
  return Object.assign(new Error(message), { code: 'MODEL_CONFIGURATION', ...(field ? { field } : {}) });
}

export function emptyAiConfig() {
  return { providers: [], defaultModel: null };
}

/** 判定主机名是否属于本机或内网（先剥离 IPv6 方括号，纯数字单标签不放行）。 */
export function isPrivateOrLocalHost(rawHostname) {
  const host = String(rawHostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true;

  // IPv4 校验：127.x / 10.x / 172.16-31.x / 192.168.x / 169.254.x
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some(n => n > 255)) return false;
    const [a, b] = octets;
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }

  // IPv6 内网/链路本地：fc00::/7 与 fe80::/10
  if (host.includes(':')) {
    return /^f[cd][0-9a-f]{0,2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  }

  // 内网保留后缀
  if (INTRANET_SUFFIXES.some(suffix => host.endsWith(suffix) && host.length > suffix.length)) {
    return true;
  }

  // 单标签内网主机名（排除纯数字）
  if (!host.includes('.') && !/^\d+$/.test(host) && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(host)) {
    return true;
  }

  return false;
}

/** 校验并规范化供应商 Base URL（要求显式 http(s)://，不静默补协议，去默认端口与尾斜杠）。 */
export function normalizeBaseUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text) throw configError('请填写 API 请求地址。', 'baseUrl');
  if (!/^https?:\/\//i.test(text)) {
    throw configError('API 请求地址须以 https:// 或 http:// 开头（仅本机/内网允许 HTTP）。', 'baseUrl');
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    throw configError('API 请求地址格式不正确，请检查后重试。', 'baseUrl');
  }
  if (url.username || url.password) {
    throw configError('API 请求地址不能包含用户名或密码。', 'baseUrl');
  }
  if (url.search || url.hash) {
    throw configError('API 请求地址不能包含查询参数或锚点。', 'baseUrl');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw configError('API 请求地址仅支持 HTTPS 或本机/内网 HTTP。', 'baseUrl');
  }
  if (url.protocol === 'http:' && !isPrivateOrLocalHost(url.hostname)) {
    throw configError('公网地址必须使用加密 HTTPS 连接，仅本机或内网地址允许 HTTP。', 'baseUrl');
  }
  // 单标签纯数字等非法 hostname（如 http://12345/v1 被 URL 解析为 IPv4）已在上述规则中拦截，
  // 额外拦截原始 host 为纯数字且无点的情形。
  const rawHost = /^https?:\/\/([^/:?#]+)/i.exec(text)?.[1] || '';
  if (rawHost && /^\d+$/.test(rawHost)) {
    throw configError('API 请求地址主机名无效，请检查后重试。', 'baseUrl');
  }
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${path}`;
}

export function isHttpsUrl(normalizedUrl) {
  return String(normalizedUrl || '').startsWith('https://');
}

export function validateModelInput(raw) {
  const id = String(raw?.id ?? '').trim();
  if (!id) throw configError('请填写模型 ID。', 'models');

  let contextWindow = null;
  const rawCtx = raw?.contextWindow;
  if (rawCtx !== null && rawCtx !== undefined && rawCtx !== '') {
    const num = typeof rawCtx === 'number' ? rawCtx : Number(String(rawCtx).trim());
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < MIN_CONTEXT_WINDOW) {
      throw configError(`上下文窗口请输入至少 ${MIN_CONTEXT_WINDOW} 的正整数，或留空表示不限制。`, 'contextWindow');
    }
    contextWindow = num;
  }

  const thinkingLevel = raw?.thinkingLevel === undefined || raw?.thinkingLevel === null || raw?.thinkingLevel === ''
    ? 'default'
    : String(raw.thinkingLevel);
  if (!THINKING_LEVELS.includes(thinkingLevel)) {
    throw configError('思考等级选项无效，请重新选择。', 'thinkingLevel');
  }

  return { id, contextWindow, thinkingLevel };
}

export function validateProviderInput(raw) {
  const name = String(raw?.name ?? '').trim();
  if (!name) throw configError('请填写供应商名称。', 'name');

  const format = String(raw?.format ?? '');
  if (!RESPONSE_FORMATS.includes(format)) {
    throw configError('请选择有效的响应格式（OpenAI Chat Completions 或 OpenAI Responses）。', 'format');
  }

  const baseUrl = normalizeBaseUrl(raw?.baseUrl);

  const rawModels = Array.isArray(raw?.models) ? raw.models : [];
  const seen = new Set();
  const models = [];
  let defaultModelId = null;

  for (const item of rawModels) {
    const model = validateModelInput(item);
    if (seen.has(model.id)) {
      throw configError(`模型 ID「${model.id}」重复，请勿重复添加。`, 'models');
    }
    seen.add(model.id);
    if (item?.isDefault === true) {
      if (defaultModelId !== null) {
        throw configError('一次保存只能将单个模型设为全局默认模型。', 'models');
      }
      defaultModelId = model.id;
    }
    models.push(model);
  }

  return { name, format, baseUrl, models, defaultModelId };
}

/** 保守估算输入文本 Token 数：中文及宽字符按 1.5，其余按 0.35，整数累计防浮点误差后向上取整。 */
export function estimateTokens(text) {
  const source = String(text ?? '');
  let wideCount = 0;
  let narrowCount = 0;
  for (const ch of source) {
    if (WIDE_CHAR_RE.test(ch) || ch.codePointAt(0) > 127) wideCount++;
    else narrowCount++;
  }
  return Math.ceil((wideCount * 150 + narrowCount * 35) / 100);
}

/** 发送前上下文窗口预算校验；超出时抛 AI_CONTEXT_EXCEEDED，不发起 HTTP 请求。 */
export function assertContextBudget(payloadText, contextWindow) {
  if (contextWindow === null || contextWindow === undefined) return;
  if (!Number.isInteger(contextWindow) || contextWindow < MIN_CONTEXT_WINDOW) return;
  const outputReserve = Math.min(4096, Math.floor(contextWindow * 0.2));
  const total = estimateTokens(payloadText) + CONTEXT_FRAME_OVERHEAD + outputReserve;
  if (total > contextWindow) {
    throw Object.assign(
      new Error('当前内容超出默认模型的上下文窗口限制，请拆分内容或更换更大上下文窗口的模型'),
      { code: 'AI_CONTEXT_EXCEEDED' }
    );
  }
}

export function resolveDefaultModel(config) {
  const ai = config?.ai;
  const ref = ai?.defaultModel;
  if (!ref || !ref.providerId || !ref.modelId || !Array.isArray(ai?.providers)) return null;
  const provider = ai.providers.find(p => p.id === ref.providerId);
  if (!provider) return null;
  const model = (provider.models || []).find(m => m.id === ref.modelId);
  if (!model) return null;
  return { provider, model };
}

/**
 * 原位剔除旧版 agent 与 modelServices 字段，返回是否发生变更及可安全清理的旧 keyRef 列表。
 * 保留仍被 jira.keyRef 或新 ai.providers[].keyRef 引用的凭据。
 */
export function stripLegacyAiFields(config) {
  if (!config || typeof config !== 'object') return { changed: false, removableKeyRefs: [] };
  const hasAgent = Object.hasOwn(config, 'agent');
  const hasServices = Object.hasOwn(config, 'modelServices');
  if (!hasAgent && !hasServices) return { changed: false, removableKeyRefs: [] };

  const candidates = new Set();
  if (typeof config.agent?.keyRef === 'string' && config.agent.keyRef) {
    candidates.add(config.agent.keyRef);
  }
  if (Array.isArray(config.modelServices)) {
    for (const service of config.modelServices) {
      if (typeof service?.keyRef === 'string' && service.keyRef) {
        candidates.add(service.keyRef);
      }
    }
  }

  delete config.agent;
  delete config.modelServices;

  const activeRefs = new Set();
  if (typeof config.jira?.keyRef === 'string' && config.jira.keyRef) {
    activeRefs.add(config.jira.keyRef);
  }
  if (Array.isArray(config.ai?.providers)) {
    for (const provider of config.ai.providers) {
      if (typeof provider?.keyRef === 'string' && provider.keyRef) {
        activeRefs.add(provider.keyRef);
      }
    }
  }

  const removableKeyRefs = [...candidates].filter(ref => !activeRefs.has(ref));
  return { changed: true, removableKeyRefs };
}

/** 生成可安全发送给渲染进程的脱敏 AI 配置快照（绝不包含 keyRef 或明文密钥）。 */
export function publicAiConfig(ai) {
  const source = ai && typeof ai === 'object' ? ai : emptyAiConfig();
  const providers = Array.isArray(source.providers)
    ? source.providers.map(provider => {
        const { keyRef, ...rest } = provider;
        return {
          ...rest,
          hasApiKey: Boolean(keyRef),
          models: Array.isArray(rest.models)
            ? rest.models.map(m => ({
                id: m.id,
                contextWindow: m.contextWindow ?? null,
                thinkingLevel: m.thinkingLevel || 'default'
              }))
            : []
        };
      })
    : [];
  const defaultModel = source.defaultModel && source.defaultModel.providerId && source.defaultModel.modelId
    ? { providerId: source.defaultModel.providerId, modelId: source.defaultModel.modelId }
    : null;
  return { providers, defaultModel };
}
