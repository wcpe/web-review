import { chromium } from 'playwright';
import pkgInfo from '../package.json' with { type: 'json' };
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
export const dataDir = join(homedir(), '.local', 'share', 'browser-review');

export function browserEnv() {
  const libs = join(dataDir, 'lib');
  if (process.platform === 'linux' && existsSync(libs))
    return { ...process.env, LD_LIBRARY_PATH: [libs, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') };
  return process.env;
}

export function locate(page, target) {
  return typeof target === 'string'
    ? page.locator('css=' + target)
    : page.getByRole(target.role, { name: target.name, exact: true });
}

// 不接受外部 CDP 地址。只在 DevTools 驱动下为本轮独立资料目录分配回环端口。
export async function withBrowser(plan, url, run) {
  const profile = await mkdtemp(join(tmpdir(), 'browser-review-'));
  const dev = plan.driver === 'devtools';
  let context, client;
  const calls = [];
  try {
    context = await chromium.launchPersistentContext(profile, {
      env: browserEnv(),
      headless: true,
      viewport: plan.viewport,
      deviceScaleFactor: 1,
      locale: 'zh-CN',
      acceptDownloads: false,
      args: dev ? ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'] : [],
    });
    const page = context.pages()[0];
    context.setDefaultTimeout(plan.timeoutMs);
    context.on('page', (other) => {
      if (other !== page) void other.close().catch(() => {});
    });
    async function call(name, args = {}) {
      const response = await client.callTool({ name, arguments: args }, undefined, {
        timeout: Math.max(16000, plan.timeoutMs + 3000),
      });
      if (response.isError) throw Error('DevTools 操作失败 ' + name);
      calls.push(name);
    }
    let navigation;
    const onResponse = (response) => {
      const request = response.request();
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigation = response;
    };
    page.on('response', onResponse);
    if (dev) {
      const port = Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
      if (!port) throw Error('浏览器没有分配调试端口');
      const pkg = require.resolve('chrome-devtools-mcp/package.json');
      const binary = fileURLToPath(new URL(require(pkg).bin['chrome-devtools-mcp'], pathToFileURL(pkg)));
      client = new Client({ name: pkgInfo.name, version: pkgInfo.version });
      const transport = new StdioClientTransport({
        command: process.execPath,
        stderr: 'pipe',
        args: [
          binary,
          '--browser-url=http://127.0.0.1:' + port,
          '--no-usage-statistics',
          '--no-performance-crux',
          '--no-page-id-routing',
          '--experimental-vision',
        ],
      });
      transport.stderr?.resume();
      await client.connect(transport);
      await call('navigate_page', { type: 'url', url, timeout: Math.max(15000, plan.timeoutMs) });
    } else {
      navigation = await page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: Math.max(15000, plan.timeoutMs),
      });
    }
    page.off('response', onResponse);
    if (!navigation?.ok()) throw Error('目标页面未成功加载');
    if (plan.ready) await locate(page, plan.ready).waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.fonts.status === 'loaded', null, { timeout: plan.timeoutMs });
    const actual = await page.evaluate(() => [innerWidth, innerHeight]);
    if (actual[0] !== plan.viewport.width || actual[1] !== plan.viewport.height)
      throw Error('视口与计划不一致，停止采集');
    return await run(page, dev ? call : null, calls);
  } finally {
    try {
      await client?.close();
    } finally {
      try {
        await context?.close();
      } finally {
        await rm(profile, { recursive: true, force: true, maxRetries: 3 });
      }
    }
  }
}

export async function act(page, call, action) {
  if ('waitMs' in action) return page.waitForTimeout(action.waitMs);
  if (action.press) return call ? call('press_key', { key: action.press }) : page.keyboard.press(action.press);
  const target = locate(page, action.click ?? action.fill ?? action.hover ?? action.wait);
  await target.waitFor({ state: 'visible' });
  if (action.wait) return;
  if (action.hover) return target.hover();
  if (!call) return action.fill ? target.fill(action.value) : target.click();
  // 使用浏览器测得的可见中心，避免 MCP 快照刷新后复用旧 uid。输入仍由 DevTools MCP 完成。
  await target.click({ trial: true });
  const point = await target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const x = Math.floor((Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2);
    const y = Math.floor((Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2);
    if (el.contains(document.elementFromPoint(x, y))) return { x, y };
  });
  if (!point) throw Error('点击位置被遮挡');
  await call('click_at', point);
  if (action.fill) {
    if (
      !(await target.evaluate(
        (el) =>
          el === document.activeElement && (el.isContentEditable || ['TEXTAREA', 'INPUT'].includes(el.tagName)),
      ))
    )
      throw Error('未聚焦输入框');
    await call('press_key', { key: 'Control+A' });
    if (action.value) await call('type_text', { text: action.value });
    else await call('press_key', { key: 'Backspace' });
  }
}
