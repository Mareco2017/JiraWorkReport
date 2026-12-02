// 主进程侧的「模型服务去向」核验：默认档（CLI 自带配置）也要能说清楚数据究竟发给谁。
// 页面没有文件系统权限，只能拿到核验结论；授予与否仍然只由本进程按可信名单决定。
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

/** 取 URL 的 origin；解析不了就返回 null，绝不猜测。 */
export function originOf(url) {
  try {
    const origin = new URL(String(url ?? '').trim()).origin;
    return origin && origin !== 'null' ? origin : null;
  } catch { return null; }
}

function unquote(value) {
  const trimmed = String(value ?? '').trim();
  const quoted = /^"([^"]*)"$/.exec(trimmed) || /^'([^']*)'$/.exec(trimmed);
  return quoted ? quoted[1] : trimmed;
}

/** 极简 TOML 取值：只要 model_provider 和 model_providers.<name>.base_url，不为此引入依赖。 */
export function readCodexProvider(content) {
  let section = '';
  let provider = '';
  const providers = {};
  for (const raw of String(content ?? '').split(/\r?\n/)) {
    const line = raw.replace(/(^|[^\\])#.*$/, '$1').trim();
    if (!line) continue;
    const header = /^\[\[?([^\]]+)\]\]?$/.exec(line);
    if (header) { section = header[1].trim(); continue; }
    const pair = /^([A-Za-z0-9_.-]+)\s*=\s*(.*)$/.exec(line);
    if (!pair) continue;
    const key = pair[1], value = unquote(pair[2]);
    if (!section) { if (key === 'model_provider') provider = value; continue; }
    const nested = /^model_providers\.([A-Za-z0-9_.-]+)$/.exec(section);
    if (nested && key === 'base_url') providers[nested[1]] = value;
  }
  return {provider, baseUrl: (provider ? providers[provider] : Object.values(providers)[0]) || ''};
}

/**
 * 解析「默认档」CLI 实际使用的模型服务地址。
 * Codex CLI：显式配置的 base_url 优先（此时它会忽略 OPENAI_BASE_URL），否则才看环境变量，最后是官方默认地址。
 */
export async function resolveDestination({engine, env = {}, home = '', read = readFile} = {}) {
  if (engine !== 'Codex CLI') {
    return {origin: null, source: 'DSH CLI', note: 'DSH CLI 的模型去向无法从本机配置可靠读取，请改用「自定义模型服务」显式填写地址。'};
  }
  const directory = env.CODEX_HOME || (home ? join(home, '.codex') : '');
  let content = '';
  if (directory) {
    try { content = await read(join(directory, 'config.toml'), 'utf8'); } catch { content = ''; }
  }
  const {provider, baseUrl} = readCodexProvider(content);
  if (baseUrl) {
    const origin = originOf(baseUrl);
    if (!origin) return {origin: null, source: 'CLI 配置', note: 'CLI 配置里的服务地址无法解析：' + baseUrl};
    return {origin, source: 'CLI 配置 model_providers.' + (provider || '*') + '.base_url'};
  }
  const fromEnv = originOf(env.OPENAI_BASE_URL);
  if (fromEnv) return {origin: fromEnv, source: '环境变量 OPENAI_BASE_URL'};
  return {origin: 'https://api.openai.com', source: 'CLI 内置默认服务', note: 'CLI 没有配置自定义服务地址，将使用官方默认地址。'};
}
