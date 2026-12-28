import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { renderReview, timeline } from '@browser-review/player';
import { sliceTimeline } from '../packages/review-player/media.mjs';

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
test('独立渲染仅包含已复核的素材和文案，标题按纯文本呈现', async (t) => {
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
  assert.equal(output.defaultDisplay, 'inline');
  for (const file of ['index.html', output.host[0].file, output.inline[0].file]) {
    const html = await readFile(join(opts.out, file), 'utf8');
    assert(!html.includes(input.title));
    assert(!html.includes('omit-me'));
    assert(html.includes(png));
  }
  await assert.rejects(renderReview(opts), { code: 'EEXIST' });
  const isolated = join(dir, 'isolated');
  const fallback = await renderReview({ ...opts, out: isolated, cardDir: join(dir, 'raw.png') });
  assert.equal(fallback.defaultDisplay, 'inline');
  assert.deepEqual(fallback.host, []);
  assert.equal(
    await readFile(join(isolated, fallback.inline[0].file), 'utf8'),
    await readFile(join(opts.out, output.inline[0].file), 'utf8'),
  );
  input.trials[0].screenshots = ['../outside.png'];
  await writeFile(join(dir, 'review.json'), JSON.stringify(input));
  await assert.rejects(renderReview({ ...opts, out: join(dir, 'bad') }), /相对路径/);
});
