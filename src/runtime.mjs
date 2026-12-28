// 浏览器驱动只在开始采集时加载。插件目录可只读，用户的项目目录不参与依赖查找。
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, readdirSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, join, delimiter, isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';
import lock from './tools-lock.json' with { type: 'json' };

const exec = promisify(execFile);
const load = createRequire(import.meta.url);
const win = process.platform === 'win32';
const home = homedir();
const cache = join(
  process.env.XDG_CACHE_HOME || (win && process.env.LOCALAPPDATA) || join(home, '.cache'),
  'browser-review',
);
const npmCache =
  process.env.npm_config_cache ||
  (win && join(process.env.LOCALAPPDATA || home, 'npm-cache')) ||
  join(home, '.npm');
const paths = () => (process.env.PATH || '').split(delimiter).filter(isAbsolute);
export class SetupError extends Error {}

function fileOnPath(command) {
  const name = win ? command + '.exe' : command;
  return paths()
    .map((dir) => join(dir, name))
    .find((p) => existsSync(p));
}

function modules() {
  const roots = new Set((process.env.NODE_PATH || '').split(delimiter).filter(isAbsolute));
  const bin = dirname(process.execPath);
  for (const dir of [bin, ...paths()]) {
    // npm 的全局前缀和指向项目 bin 的符号链接。
    roots.add(resolve(dir, win ? 'node_modules' : '../lib/node_modules'));
    if (dir.endsWith('.bin')) roots.add(dirname(dir));
    for (const cmd of ['playwright', 'playwright-core', 'chrome-devtools-mcp']) {
      try {
        const real = realpathSync(join(dir, cmd));
        const i = real.lastIndexOf('node_modules');
        if (i >= 0) roots.add(real.slice(0, i + 'node_modules'.length));
      } catch {}
    }
  }
  if (process.env.npm_config_prefix)
    roots.add(join(process.env.npm_config_prefix, win ? 'node_modules' : 'lib/node_modules'));
  // npx 启动的官方 MCP 也会在自己的缓存里安装这些包。
  const npx = join(npmCache, '_npx');
  try {
    for (const key of readdirSync(npx).filter((v) => /^[a-f0-9]{16}$/.test(v)))
      roots.add(join(npx, key, 'node_modules'));
  } catch {
    // npx 从未运行或该缓存只对另一个用户可读。
  }
  return roots;
}

function installed(name) {
  const match = (dir) => {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      // 优先复用同一主、次版本内不低于已验证补丁号的稳定版。
      const [major, minor, patch] = lock[name].version.split('.');
      const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(pkg.version);
      return (
        pkg.name === name && version?.[1] === major && version[2] === minor && Number(version[3]) >= Number(patch)
      );
    } catch {
      return false;
    }
  };
  // 开发检出和旧版命令行仍可使用仓库内的依赖。独立插件不从宿主工作目录加载代码。
  if (typeof BROWSER_REVIEW_PLUGIN === 'undefined') {
    try {
      const dir = dirname(load.resolve(name + '/package.json'));
      if (match(dir)) return dir;
    } catch {}
  }
  for (const base of modules()) {
    for (const sub of [
      '',
      'playwright/node_modules',
      '@playwright/mcp/node_modules',
      '@playwright/test/node_modules',
    ]) {
      const dir = join(base, sub, name);
      if (match(dir)) return dir;
    }
  }
}

function npmCommand() {
  const bin = dirname(process.execPath);
  for (const path of [
    join(bin, 'node_modules/npm/bin/npm-cli.js'),
    resolve(bin, '../lib/node_modules/npm/bin/npm-cli.js'),
  ]) {
    if (existsSync(path)) return [process.execPath, path];
  }
  return ['npm'];
}

// 只安装锁文件列出的单包。先在临时目录完整安装并校验，再原子发布，兼容多个宿主并行启动。
async function prepare(name) {
  const spec = lock[name];
  if (!spec) throw new SetupError('当前平台缺少 ' + name + '，请在 PATH 中提供兼容版本。');
  const key =
    name.replace('/', '-') + '-' + spec.version + '-' + spec.integrity.slice(7, 19).replace(/[^a-zA-Z0-9]/g, '');
  const dest = join(cache, key),
    file = join('node_modules', name);
  const dir = join(dest, file);
  if (existsSync(join(dir, 'package.json'))) return dir;
  if (process.env.WEB_REVIEW_OFFLINE === '1')
    throw new SetupError('离线模式缺少 ' + name + ' ' + spec.version + '，未访问目标页面。');
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const work = await mkdtemp(join(cache, '.install-'));
  try {
    const pkg = { private: true, dependencies: { [name]: spec.version } };
    await writeFile(join(work, 'package.json'), JSON.stringify(pkg));
    await writeFile(
      join(work, 'package-lock.json'),
      JSON.stringify({ lockfileVersion: 3, packages: { '': pkg, ['node_modules/' + name]: spec } }),
    );
    const [cmd, ...args] = npmCommand();
    await exec(
      cmd,
      [
        ...args,
        'ci',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--no-bin-links',
        '--prefer-offline',
        '--fetch-retries=1',
      ],
      { cwd: work, timeout: 120000, windowsHide: true },
    );
    const info = JSON.parse(readFileSync(join(work, file, 'package.json'), 'utf8'));
    if (info.name !== name || info.version !== spec.version) throw Error();
    try {
      await rename(work, dest);
    } catch (e) {
      if (!existsSync(join(dir, 'package.json'))) throw e;
    }
    return dir;
  } catch {
    throw new SetupError(
      '未能在用户缓存中准备 ' + name + ' ' + spec.version + '，请检查 npm、网络和缓存权限。未访问目标页面。',
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export async function browserTools(dev) {
  const get = async (name) => installed(name) || prepare(name);
  const core = await get('playwright-core');
  const { chromium } = load(core);
  let binary;
  if (dev) {
    const dir = await get('chrome-devtools-mcp');
    binary = join(dir, load(join(dir, 'package.json')).bin['chrome-devtools-mcp']);
  }
  return { chromium, core, binary };
}

export async function ensureMedia() {
  for (const name of ['ffmpeg', 'ffprobe']) {
    if (fileOnPath(name)) continue;
    const dir = await prepare('@' + name + '-installer/' + process.platform + '-' + process.arch);
    const file = join(dir, win ? name + '.exe' : name);
    if (!win) await chmod(file, 0o755);
    process.env.PATH = [dir, process.env.PATH].join(delimiter);
  }
}

export async function browserOptions({ core, chromium }) {
  let browserDir = dirname(chromium.executablePath());
  while (!/^chromium-\d+$/.test(basename(browserDir)) && browserDir !== dirname(browserDir)) {
    browserDir = dirname(browserDir);
  }
  const root = dirname(browserDir);
  const revision = load(join(core, 'browsers.json')).browsers.find(
    (b) => b.name === 'chromium-headless-shell',
  )?.revision;
  const shell = join(root, 'chromium_headless_shell-' + revision);
  if (existsSync(shell)) return {};
  if (existsSync(chromium.executablePath())) return { executablePath: chromium.executablePath() };
  const chrome =
    ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].map(fileOnPath).find(Boolean) ||
    [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
        .filter(Boolean)
        .map((dir) => join(dir, 'Google/Chrome/Application/chrome.exe')),
    ].find((p) => existsSync(p));
  if (chrome) return { executablePath: chrome };
  if (process.env.WEB_REVIEW_OFFLINE === '1')
    throw new SetupError('离线模式下没有可用的 Chromium，未访问目标页面。');
  try {
    await exec(process.execPath, [join(core, 'cli.js'), 'install', 'chromium', '--only-shell'], {
      timeout: 180000,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_GC: '1' },
    });
    return {};
  } catch {
    throw new SetupError('无法准备 Chromium，请检查浏览器缓存、网络或系统运行库。未访问目标页面。');
  }
}
