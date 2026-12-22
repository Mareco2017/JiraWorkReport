import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join, basename } from 'node:path';
import { spawn } from 'node:child_process';

function parseArgs(argv) {
  const opts = {
    tag: '',
    dir: 'dist/release-assets',
    repo: 'Mareco2017/JiraWorkReport',
    proxy: '',
    publish: false,
    onlyMissing: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--tag' && argv[i + 1]) opts.tag = argv[++i];
    else if (arg === '--dir' && argv[i + 1]) opts.dir = argv[++i];
    else if (arg === '--repo' && argv[i + 1]) opts.repo = argv[++i];
    else if (arg === '--proxy' && argv[i + 1]) opts.proxy = argv[++i];
    else if (arg === '--publish') opts.publish = true;
    else if (arg === '--only-missing') opts.onlyMissing = true;
    else if (arg === '--help' || arg === '-h') {
      console.log(`用法: node scripts/upload-release.mjs [选项]
  --tag <tag>       目标 Release 标签（默认读取 package.json -> v<version>）
  --dir <dir>       附件目录（默认 dist/release-assets）
  --repo <owner/r>  仓库名（默认 Mareco2017/JiraWorkReport）
  --proxy <url>     可选 HTTP 代理（默认直连，忽略环境代理）
  --only-missing    跳过远端已存在且字节数一致的附件
  --publish         全部上传并校验字节数后直接发布草稿 Release

说明: 通过环境变量 GH_TOKEN / GITHUB_TOKEN 传入具备 contents: write 权限的 GitHub Token；若未设置则会隐藏回显交互式输入，脚本不会保存或打印 Token。`);
      process.exit(0);
    } else {
      throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }
  return opts;
}

function promptSecret(promptText) {
  return new Promise((resolvePromise, rejectPromise) => {
    if (!process.stdin.isTTY) {
      rejectPromise(new Error('未设置 GH_TOKEN / GITHUB_TOKEN，且当前不是交互终端'));
      return;
    }
    process.stdout.write(promptText);
    const stdin = process.stdin;
    const prevRaw = stdin.isRaw;
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const cleanup = () => {
      stdin.removeListener('data', onData);
      if (stdin.isTTY) stdin.setRawMode(Boolean(prevRaw));
      stdin.pause();
    };
    const onData = chunk => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          process.stdout.write('\n');
          resolvePromise(value.trim());
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          process.stdout.write('\n');
          rejectPromise(new Error('已取消输入'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

function proxyArgs(proxy) {
  return proxy ? ['-x', proxy] : ['--noproxy', '*'];
}

function runCurl(args, { capture = false } = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('curl', args, {
      stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    });
    let out = '';
    if (capture) child.stdout.on('data', d => { out += d; });
    child.on('error', rejectPromise);
    child.on('close', code => {
      if (code === 0) resolvePromise(out);
      else rejectPromise(new Error(`curl 退出码 ${code}`));
    });
  });
}

async function apiJson(method, url, token, proxy, body) {
  const args = [
    '-fsS',
    ...proxyArgs(proxy),
    '-X', method,
    '-H', `Authorization: Bearer ${token}`,
    '-H', 'Accept: application/vnd.github+json',
    '-H', 'X-GitHub-Api-Version: 2022-11-28',
  ];
  if (body !== undefined) {
    args.push('-H', 'Content-Type: application/json', '-d', JSON.stringify(body));
  }
  args.push(url);
  const raw = await runCurl(args, { capture: true });
  return raw.trim() ? JSON.parse(raw) : null;
}

function contentTypeFor(name) {
  if (name.endsWith('.zip')) return 'application/zip';
  if (name.endsWith('.json')) return 'application/json';
  if (name.endsWith('.txt')) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(await readFile(resolve('package.json'), 'utf8'));
  const tag = opts.tag || `v${pkg.version}`;
  const dir = resolve(opts.dir);
  if (!existsSync(dir)) throw new Error(`附件目录不存在: ${dir}`);

  const entries = (await readdir(dir))
    .filter(name => /\.(zip|txt|json)$/i.test(name))
    .sort((a, b) => {
      const aSmall = a.endsWith('.zip') ? 1 : 0;
      const bSmall = b.endsWith('.zip') ? 1 : 0;
      return aSmall - bSmall || a.localeCompare(b);
    });
  if (!entries.length) throw new Error(`附件目录中没有可上传文件: ${dir}`);

  let token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '').trim();
  if (!token) token = await promptSecret('粘贴 GitHub Token（具备 contents: write，输入不回显）: ');
  if (!token) throw new Error('Token 不能为空');

  const apiBase = `https://api.github.com/repos/${opts.repo}`;
  const releases = await apiJson('GET', `${apiBase}/releases?per_page=30`, token, opts.proxy);
  const release = releases.find(r => r.tag_name === tag);
  if (!release) throw new Error(`未找到标签为 ${tag} 的 Release（包括草稿）`);

  console.log(`目标 Release: ${release.name || tag} (id=${release.id}, draft=${release.draft})`);
  const uploadBase = release.upload_url.split('{')[0];
  const existingByName = new Map((release.assets || []).map(a => [a.name, a]));

  for (const name of entries) {
    const filePath = join(dir, name);
    const localSize = (await stat(filePath)).size;
    const existing = existingByName.get(name);

    if (existing && opts.onlyMissing && existing.state === 'uploaded' && existing.size === localSize) {
      console.log(`跳过已上传: ${name} (${localSize} B)`);
      continue;
    }

    if (existing) {
      console.log(`删除旧/异常附件: ${name} (id=${existing.id}, state=${existing.state}, size=${existing.size})`);
      await apiJson('DELETE', `${apiBase}/releases/assets/${existing.id}`, token, opts.proxy);
    }

    console.log(`\n>>> 上传 ${basename(filePath)} (${(localSize / 1024 / 1024).toFixed(2)} MB)`);
    const uploadUrl = `${uploadBase}?name=${encodeURIComponent(name)}`;
    const resRaw = await runCurl([
      '-fL',
      ...proxyArgs(opts.proxy),
      '--progress-bar',
      '--retry', '3',
      '--retry-delay', '5',
      '-X', 'POST',
      '-H', `Authorization: Bearer ${token}`,
      '-H', `Content-Type: ${contentTypeFor(name)}`,
      '--data-binary', `@${filePath}`,
      uploadUrl,
    ], { capture: true });

    const uploaded = JSON.parse(resRaw);
    if (uploaded.size !== localSize || uploaded.state !== 'uploaded') {
      throw new Error(`上传校验失败: ${name} 本地 ${localSize} B, 远端 ${uploaded.size} B (state=${uploaded.state})`);
    }
    console.log(`    已就绪: ${uploaded.name} (${uploaded.size} B)`);
  }

  if (opts.publish && release.draft) {
    console.log(`\n正在发布 ${tag}...`);
    const published = await apiJson('PATCH', `${apiBase}/releases/${release.id}`, token, opts.proxy, { draft: false });
    console.log(`发布成功: ${published.html_url}`);
  } else {
    console.log(`\n全部附件上传并校验完成: ${release.html_url}`);
  }
}

main().catch(err => {
  console.error(`\n失败: ${err.message}`);
  process.exit(1);
});
