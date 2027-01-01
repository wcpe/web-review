import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { demoPlan, record, browserEnv } from '../runtime/capture.mjs';
import { readPlan, validate, runReview, render } from '../runtime/review.mjs';
import { renderReview } from '../runtime/player.mjs';
import { browserTools, browserOptions } from '../runtime/tools.mjs';

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'browser-check-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'run');
}

for (const driver of ['devtools', 'playwright']) {
  test(driver + ' 输入和断言真实生效，画面之外不保存表单值', async (t) => {
    const dir = await workspace(t);
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        '<input id="q" value="旧值"><button onclick="this.innerText=document.querySelector(\'#q\').value">确定</button>',
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const value = '春天 232';
    let p = validate({
      title: '输入',
      driver,
      url: 'http://127.0.0.1:' + server.address().port,
      evidence: 'screenshots',
      timeoutMs: 1500,
      trials: [
        {
          label: '提交',
          actions: [{ fill: '#q', value }, { press: 'Tab' }, { press: 'Enter' }],
          settleMs: 0,
          checks: [
            { label: '内容一致', selector: 'button', text: value },
            { label: '输入值', selector: '#q', value },
          ],
        },
      ],
    });
    const report = await record(p, dir);
    assert.deepEqual(
      report.trials[0].checks.map((c) => c.verdict),
      ['通过', '通过'],
    );
    assert(!JSON.stringify(report).includes(value));
    if (driver === 'devtools') assert(report.metadata.tools.includes('type_text'));
    assert.equal((await readdir(dir)).filter((f) => f.endsWith('.png')).length, 2);
    assert(!(await readdir(dir)).some((f) => f.endsWith('.mp4')));
  });
}

test('失败与人工复核分别记录，操作中止后不执行后续输入，现有目录不覆盖', async (t) => {
  const dir = await workspace(t);
  const p = validate({
    title: '异常',
    url: 'demo',
    timeoutMs: 300,
    evidence: 'screenshots',
    trials: [
      {
        label: '首屏',
        settleMs: 0,
        checks: [{ selector: '#count', text: '未知', label: '内容' }, { label: '看布局' }],
      },
      {
        label: '中止',
        settleMs: 0,
        actions: [{ click: '#missing' }],
        checks: [{ selector: '#count', visible: true, label: '结果' }],
      },
      { label: '跳过', actions: [{ click: 'button' }], checks: [{ label: '检查' }] },
    ],
  });
  const result = await runReview(p, dir);
  assert.deepEqual(result.counts, { 失败: 2, 待核对: 1, 证据不足: 2 });
  const log = JSON.parse(await readFile(join(dir, 'preview/evidence.json')));
  assert.deepEqual(log.metadata.skipped, ['跳过']);
  assert.equal(log.trials.length, 2);
  await assert.rejects(record(p, dir), { code: 'EEXIST' });
});

test('真实录屏、点击时间、聚焦、卡片与浏览器回放', async (t) => {
  const dir = await workspace(t);
  const p = await readPlan(fileURLToPath(demoPlan));
  const result = await runReview(p, dir);
  assert.deepEqual(result.counts, { 通过: 6 });
  const trialData = JSON.parse(await readFile(join(dir, 'review.json')));
  for (const row of trialData.trials) {
    assert.equal(row.cues.filter((c) => c.button === 1).length, 1);
    for (const c of [...row.cues, ...row.checks]) assert(c.atMs >= 0 && c.atMs < row.endMs - row.startMs);
  }
  assert(trialData.trials[1].cues.some((c) => c.zoom === 1.6));
  const card = await render(dir, true);
  assert.equal(card.defaultDisplay, 'inline');
  assert.equal(card.host.length, 1);
  assert.equal(card.inline.length, 1);
  assert.equal(card.host[0].video.fps, 30);
  const fragment = await readFile(join(dir, 'delivery', card.inline[0].file), 'utf8');
  assert(fragment.includes('data:video/mp4;base64,'));
  assert(!fragment.includes('data:image/png;base64,'));
  assert((await readFile(card.report, 'utf8')).includes('data:image/png;base64,'));
  // 同一份录像也可以只导出截图。即使输入有视频，交付仍须服从本次证据模式。
  const stills = await renderReview({
    dir,
    out: join(dir, 'shots'),
    cardDir: join(dir, 'unused'),
    evidence: 'screenshots',
  });
  assert.equal(stills.defaultDisplay, 'report');
  assert.deepEqual(stills.inline, []);
  assert.deepEqual(stills.host, []);
  assert((await readFile(stills.report, 'utf8')).includes('data:image/png;base64,'));
  const isolated = await renderReview({
    dir,
    out: join(dir, 'video-only'),
    cardDir: join(dir, 'review.json'),
    evidence: 'video',
  });
  assert.equal(isolated.defaultDisplay, 'inline');
  assert.equal(isolated.inline.length, 1);
  assert.deepEqual(isolated.host, []);
  assert(Buffer.byteLength(fragment) < 1000000);
  const tools = await browserTools(false);
  const browser = await tools.chromium.launch({ env: browserEnv(), ...(await browserOptions(tools)) });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  const exceptions = [];
  page.on('pageerror', (e) => exceptions.push(e.message));
  await page.setContent(fragment);
  await page.locator('video').evaluate((v) => v.pause());
  await page.locator('#play').click();
  await page.waitForFunction(() => document.querySelector('video').currentTime > 0.1);
  await page.locator('#play').click();
  assert(await page.locator('video').evaluate((v) => v.paused));
  await page.locator('.check').last().click();
  await page.waitForFunction(
    (t) => document.querySelector('video').currentTime >= t,
    trialData.trials.at(-1).startMs / 1000,
  );
  assert.equal(await page.locator('.step-icon svg').count(), trialData.trials.length);
  assert.equal(await page.locator('.check .mark svg').count(), 6);
  await page.locator('video').evaluate((v) => v.pause());
  await page.locator('#workspace').evaluate((node) => node.remove());
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(exceptions, []);
  const broken = await browser.newPage();
  await broken.setContent(fragment.replace(/data:video\/mp4;base64,[A-Za-z0-9+/=]+/, 'data:video/mp4;base64,YQ=='));
  await broken.getByText(/视频加载失败/).waitFor({ timeout: 5000 });
  assert(await broken.locator('#still').isHidden());
  assert.equal(await broken.locator('#thumbs img').count(), 0);
});

test('目标返回错误页面时，不能以隐藏检查通过验收', async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(404);
    res.end('missing');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  for (const driver of ['devtools', 'playwright']) {
    const dir = await workspace(t);
    const p = validate({
      driver,
      title: '检查',
      url: 'http://127.0.0.1:' + server.address().port,
      evidence: 'screenshots',
      trials: [{ label: '清单', checks: [{ label: '隐藏', selector: '#list', visible: false }] }],
    });
    await assert.rejects(record(p, dir), /未成功加载|DevTools 操作失败/);
  }
});

test('本地准备阶段失败时不落任何画面，不执行验收动作', async (t) => {
  const dir = await workspace(t);
  const p = await readPlan(fileURLToPath(demoPlan));
  await assert.rejects(
    runReview(p, dir, {
      beforeRecord: async (page) => {
        assert(await page.locator('#list').isVisible());
        throw new Error('未进入目标页');
      },
    }),
    /未进入目标页/,
  );
  assert.deepEqual(await readdir(dir), []);
});
