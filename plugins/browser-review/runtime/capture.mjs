import { browserOptions, browserTools } from './tools.mjs';
import plugin from '../.codex-plugin/plugin.json' with { type: 'json' };
import { Client, StdioClientTransport } from './vendor.mjs';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

import { createServer } from 'node:http';
import { once } from 'node:events';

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
  const dev = plan.driver === 'devtools';
  const tools = await browserTools(dev);
  const options = await browserOptions(tools);
  const profile = await mkdtemp(join(tmpdir(), 'browser-review-'));
  let context, client;
  const calls = [];
  try {
    context = await tools.chromium.launchPersistentContext(profile, {
      ...options,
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
      client = new Client({ name: plugin.name, version: plugin.version });
      const transport = new StdioClientTransport({
        command: process.execPath,
        stderr: 'pipe',
        args: [
          tools.binary,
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

const exec = promisify(execFile);
export const demoPlan = new URL('../skills/browser-visual-acceptance/assets/plan.yaml', import.meta.url);

async function demo(run) {
  const body = await readFile(new URL('./demo.html', import.meta.url));
  const server = createServer((req, res) => {
    res.writeHead(req.url === '/' ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(req.url === '/' ? body : '');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    return await run('http://127.0.0.1:' + server.address().port + '/');
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function verify(page, check, timeout) {
  const { label, selector } = check;
  if (!selector) return { label, verdict: '待核对' };
  const el = locate(page, selector);
  try {
    if ('visible' in check) await el.waitFor({ state: check.visible ? 'visible' : 'hidden', timeout });
    else {
      const stop = performance.now() + timeout;
      while (true) {
        const remaining = Math.ceil(stop - performance.now());
        if (remaining <= 0) throw Error();
        await el.waitFor({ state: 'visible', timeout: remaining });
        if (
          'text' in check
            ? (await el.innerText({ timeout: remaining })).includes(check.text)
            : 'value' in check
              ? (await el.inputValue({ timeout: remaining })) === check.value
              : (await el.isChecked({ timeout: remaining })) === check.checked
        )
          break;
        await sleep(75);
      }
    }
    return { label, verdict: '通过' };
  } catch {
    return { label, verdict: '失败', note: '在限定时间内未确认唯一目标满足预期，请核对页面和定位条件。' };
  }
}

// 只接收主文档内的实际指针事件，排除按键内容、DOM、URL 和控制台日志。
async function pointerEvents(page, onPoint) {
  await page.exposeBinding('__browserReviewPoint', ({ frame }, x, y, button) => {
    if (
      frame === page.mainFrame() &&
      [x, y].every((n) => typeof n === 'number' && n >= 0 && n <= 1) &&
      [0, 1, 2, 3].includes(button)
    )
      onPoint(x, y, button);
  });
  function listen() {
    const point = (e) => {
      if (!e.isTrusted) return;
      void window.__browserReviewPoint(
        e.clientX / innerWidth,
        e.clientY / innerHeight,
        e.type === 'pointerdown' ? e.button + 1 : 0,
      );
    };
    addEventListener('pointerdown', point, true);
    addEventListener('pointermove', point, true);
  }
  await page.addInitScript(listen);
  await page.evaluate(listen);
}

async function capture(plan, dir, page, call, calls) {
  const video = plan.evidence !== 'screenshots';
  const trials = [];
  let active, action, start;
  const elapsed = () => Math.floor(performance.now() - start);
  if (video) {
    await pointerEvents(page, (x, y, button) => {
      if (!action || !active || active.cues.length >= 200) return;
      const atMs = elapsed() - active.startMs;
      const cue = { atMs, x, y };
      if (button) cue.button = button;
      if (action.zoom && (button || action.hover)) cue.zoom = action.zoom;
      const last = active.cues.at(-1);
      if (!button && last && !last.button && atMs - last.atMs < 40) active.cues.pop();
      active.cues.push(cue);
    });
    await page.screencast.start({ path: join(dir, 'native.mp4'), fps: 30, size: plan.viewport });
  }
  start = performance.now();
  const skipped = [];
  try {
    for (const [index, step] of plan.trials.entries()) {
      const id = 'step-' + (index + 1);
      const row = { id, label: step.label, startMs: elapsed(), checks: [], cues: [] };
      trials.push(row);
      active = row;
      const screen = async (phase) => {
        const filename = id + '-' + phase + '.png';
        await page.screenshot({ path: join(dir, filename), type: 'png' });
        (row.screenshots ??= []).push(filename);
      };
      if (!video) await screen('before');
      await sleep(video ? 340 : 40);
      let failedAction = false;
      for (const [i, op] of step.actions.entries()) {
        action = op;
        try {
          await act(page, call, op);
          if (op.click || op.fill || op.press || op.hover) await sleep(230);
        } catch {
          row.checks.push({
            label: '第 ' + (i + 1) + ' 个操作未完成',
            verdict: '失败',
            atMs: elapsed() - row.startMs,
            note: '已停止后续输入，不自动重试。',
          });
          failedAction = true;
          break;
        } finally {
          action = null;
        }
      }
      for (const check of step.checks) {
        const result = failedAction
          ? { label: check.label, verdict: '证据不足' }
          : await verify(page, check, plan.timeoutMs);
        row.checks.push({ ...result, atMs: elapsed() - row.startMs });
      }
      await sleep(step.settleMs + 80);
      if (!video) await screen('after');
      row.endMs = elapsed();
      if (video) row.shotMs = Math.min(row.endMs - row.startMs - 1, row.checks.at(-1).atMs + 80);
      if (failedAction) {
        for (const later of plan.trials.slice(index + 1)) {
          skipped.push(later.label);
          for (const check of later.checks)
            row.checks.push({
              label: later.label + ' · ' + check.label,
              verdict: '证据不足',
              note: '前序操作中止，本项未执行。',
            });
        }
        break;
      }
    }
    if (video) await sleep(420);
  } finally {
    if (video) await page.screencast.stop();
  }
  const report = {
    title: plan.title,
    summary: plan.summary ?? '',
    trials,
    metadata: { driver: plan.driver, viewport: plan.viewport, tools: calls, skipped },
  };
  if (video) {
    // Chromium 使用可变帧率 AV1。保留原片，按时间戳生成 H.264 以兼容宿主播放器和导出。
    await exec(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-n',
        '-threads',
        '2',
        '-i',
        'native.mp4',
        '-an',
        '-map_metadata',
        '-1',
        '-vf',
        'fps=30:round=up',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-preset',
        'fast',
        '-crf',
        '16',
        '-threads',
        '2',
        '-movflags',
        '+faststart',
        'capture.mp4',
      ],
      { cwd: dir },
    );
    report.video = 'capture.mp4';
    const probe = await exec(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=duration,width,height,nb_frames',
        '-of',
        'json',
        report.video,
      ],
      { cwd: dir },
    );
    const stream = JSON.parse(probe.stdout).streams[0];
    const tail = +stream.duration * 1000 - trials.at(-1).endMs;
    if (
      stream.width !== plan.viewport.width ||
      stream.height !== plan.viewport.height ||
      !(tail >= 0 && tail < 1300)
    )
      throw Error('录制尺寸或时长与操作记录不一致，保留原件供排查');
    report.metadata.frames = Number(stream.nb_frames);
  }
  await writeFile(join(dir, 'review.json'), JSON.stringify(report, null, 2), { flag: 'wx' });
  return report;
}

export async function record(plan, dir, beforeRecord) {
  await mkdir(dir, { mode: 0o700 });
  const run = (url) =>
    withBrowser(plan, url, async (page, call, calls) => {
      // 本地 Playwright 接入点。准备工作在录屏和事件监听之前完成，计划与 MCP 均不接受代码。
      if (beforeRecord) await beforeRecord(page);
      return capture(plan, dir, page, call, calls);
    });
  return plan.url === 'demo' ? demo(run) : run(plan.url);
}
