import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoPlan } from '../runtime/capture.mjs';
import { readPlan, validate } from '../runtime/review.mjs';
import { renderReview, timeline } from '../runtime/player.mjs';
import { sliceTimeline } from '../runtime/media.mjs';

test('YAML 和 JSON 计划使用同一套校验规则', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'plan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await readPlan(fileURLToPath(demoPlan));
  const file = join(dir, 'plan.json');
  await writeFile(file, JSON.stringify(plan));
  assert.deepEqual(await readPlan(file), plan);
  assert.equal((await readPlan(file, { driver: 'devtools' })).driver, 'devtools');
  const broken = join(dir, 'bad.yml');
  await writeFile(broken, 'title: a\ntitle: private-form-value');
  await assert.rejects(readPlan(broken), (err) => !err.message.includes('private-form-value'));
});
test('不执行无预期、非法 URL、伪造结论或不受支持的输入', async () => {
  const plan = await readPlan(fileURLToPath(demoPlan));
  for (const url of ['file:///settings', 'javascript:1', 'https://user:pw@example.org'])
    assert.throws(() => validate({ ...plan, url }));
  for (const step of [
    { checks: [] },
    { checks: [{ label: '跳过', verdict: '通过' }] },
    { actions: [{ evaluate: '1' }] },
    { actions: [{ click: '#a', zoom: 5 }] },
    { checks: [{ selector: '#a', label: '项' }] },
  ])
    assert.throws(() => validate({ ...plan, trials: [{ ...plan.trials[0], ...step }] }));
  assert.throws(() => validate({ ...plan, viewport: { width: 391, height: 844 } }));
});

const clip = {
  id: 'one',
  label: '示例',
  startMs: 200,
  endMs: 1200,
  checks: [
    { label: '前', atMs: 299 },
    { label: '后', atMs: 300, verdict: '通过' },
  ],
  cues: [{ atMs: 350, x: 0.3, y: 0.1, zoom: 1.7, moveMs: 100 }],
};
const report = { title: '记录', video: 'capture.mp4', trials: [clip] };
test('分段边界只计一次检查点，保留局部时间和聚焦参数', () => {
  const full = timeline(report);
  const [a, b] = [sliceTimeline(full, 0, 500), sliceTimeline(full, 500, 1200)];
  assert.deepEqual(a.trials[0].checks, [{ label: '前', atMs: 299, verdict: '待核对' }]);
  assert.deepEqual(b.trials[0].checks, [{ label: '后', atMs: 0, verdict: '通过' }]);
  assert.deepEqual(b.trials[0].cues, [{ ...clip.cues[0], atMs: 50, moveMs: 50 }]);
  assert.equal(full.trials[0].startMs, 200);
});
test('播放器拒绝越界的步骤、检查点和坐标', () => {
  for (const change of [
    { id: '../other' },
    { endMs: 200 },
    { shotMs: 1000 },
    { checks: [{ label: '过晚', atMs: 1000 }] },
    { cues: [{ atMs: 1, x: 2, y: 0.5 }] },
  ]) {
    assert.throws(() => timeline({ ...report, trials: [{ ...clip, ...change }] }));
  }
  assert.throws(() => timeline({ ...report, trials: [clip, clip] }));
});
test('纯截图仅生成报告和证据，卡片清单为空且不写宿主目录', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'browser-render-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  await writeFile(join(dir, 'raw.png'), Buffer.from(png, 'base64'));
  const input = {
    title: '</script><em>标题</em>',
    metadata: { private: 'omit-me' },
    trials: [{ ...clip, screenshots: ['raw.png'] }],
  };
  await writeFile(join(dir, 'review.json'), JSON.stringify(input));
  const opts = { dir, out: join(dir, 'view'), cardDir: join(dir, 'cards'), evidence: 'screenshots' };
  const output = await renderReview(opts);
  assert.equal(output.defaultDisplay, 'report');
  assert.deepEqual(output.inline, []);
  assert.deepEqual(output.host, []);
  const manifest = JSON.parse(await readFile(join(opts.out, 'cards.json')));
  assert.deepEqual(manifest, { defaultDisplay: 'report', inline: [], host: [] });
  assert.deepEqual((await readdir(opts.out)).sort(), ['cards.json', 'evidence.json', 'index.html', 'one-before.png']);
  await assert.rejects(readdir(opts.cardDir), { code: 'ENOENT' });
  const html = await readFile(output.report, 'utf8');
  assert(!html.includes(input.title));
  assert(!html.includes('omit-me'));
  assert(html.includes(png));
  assert.equal(await readFile(join(opts.out, 'one-before.png'), 'base64'), png);
  await assert.rejects(renderReview(opts), { code: 'EEXIST' });
  await assert.rejects(renderReview({ ...opts, evidence: 'both', out: join(dir, 'no-video') }), /素材不一致/);
  await assert.rejects(readdir(opts.cardDir), { code: 'ENOENT' });
  input.trials[0].screenshots = ['../outside.png'];
  await writeFile(join(dir, 'review.json'), JSON.stringify(input));
  await assert.rejects(renderReview({ ...opts, out: join(dir, 'bad') }), /相对路径/);
});
