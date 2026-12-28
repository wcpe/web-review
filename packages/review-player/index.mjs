import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';
import { digest, fillPage, cards } from './cards.mjs';
import { reportMedia, videoInfo } from './media.mjs';

const exec = promisify(execFile);
const ms = z.number().int().nonnegative().safe();
const unit = z.number().min(0).max(1);
const verdict = z.enum(['通过', '失败', '待核对', '证据不足', '未复现']);
const check = z.object({
  label: z.string().min(1),
  atMs: ms.optional(),
  verdict: verdict.default('待核对'),
  note: z.string().optional(),
});
const cue = z.object({
  atMs: ms,
  x: unit.optional(),
  y: unit.optional(),
  text: z.string().optional(),
  button: z.number().int().min(1).max(5).optional(),
  zoom: z.number().min(1).max(3).optional(),
  moveMs: ms.optional(),
});
const trial = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  label: z.string().min(1),
  startMs: ms,
  endMs: ms,
  shotMs: ms.optional(),
  checks: z.array(check).min(1),
  cues: z.array(cue).default([]),
  screenshots: z.array(z.string()).min(1).optional(),
});
const schema = z.object({
  title: z.string().min(1),
  summary: z.string().optional(),
  video: z.string().optional(),
  trials: z.array(trial).min(1),
  metadata: z.record(z.unknown()).optional(),
});

export function timeline(input) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw Error('回放记录格式无效，请检查 ' + parsed.error.issues[0].path.join('.'));
  const report = parsed.data;
  let last = 0;
  const seen = new Set();
  for (const t of report.trials) {
    const duration = t.endMs - t.startMs;
    if (
      seen.has(t.id) ||
      t.startMs < last ||
      duration <= 0 ||
      t.shotMs >= duration ||
      t.checks.some((c) => c.atMs >= duration)
    )
      throw Error('重复片段或时间越界');
    if (!!report.video === !!t.screenshots) throw Error('请选择一段视频或分步截图');
    t.cues.forEach((c, i) => {
      const point = c.x !== undefined && c.y !== undefined;
      if (
        c.atMs >= duration ||
        c.atMs < (t.cues[i - 1]?.atMs ?? 0) ||
        c.moveMs > c.atMs ||
        (!point && (!c.text || [c.x, c.y, c.button, c.zoom, c.moveMs].some((x) => x !== undefined)))
      )
        throw Error('指针标记无效');
    });
    seen.add(t.id);
    last = t.endMs;
  }
  report.durationMs = last;
  return report;
}

async function localFile(root, file) {
  if (isAbsolute(file) || file.includes(':') || file.split(/[\\/]/).includes('..'))
    throw Error('请使用本地相对路径');
  const path = join(root, file);
  const rel = relative(root, await realpath(path));
  if (isAbsolute(rel) || rel.startsWith('..') || !(await lstat(path)).isFile()) throw Error('无效的本地文件路径');
  return path;
}

async function extract(video, dest, atMs) {
  await exec('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-n',
    '-protocol_whitelist',
    'file',
    '-f',
    'mov',
    '-threads',
    '2',
    '-ss',
    String(atMs / 1000),
    '-i',
    video,
    '-map',
    '0:v:0',
    '-frames:v',
    '1',
    '-threads',
    '2',
    dest,
  ]);
  if (!(await lstat(dest)).size) throw Error('未能读取关键帧');
}

export async function renderReview({ dir, out, cardDir, evidence }) {
  const root = await realpath(dir);
  const report = timeline(JSON.parse(await readFile(await localFile(root, 'review.json'), 'utf8')));
  const page =
    typeof BROWSER_REVIEW_TEMPLATE === 'undefined'
      ? await readFile(new URL('./review.html', import.meta.url), 'utf8')
      : BROWSER_REVIEW_TEMPLATE;
  const files = [];
  const video = report.video ? await localFile(root, report.video) : null;
  if (!['both', 'video', 'screenshots'].includes(evidence) || (!video && evidence !== 'screenshots'))
    throw Error('证据模式与素材不一致');
  if (video) {
    report.videoInfo = videoInfo(video);
    if (report.durationMs > report.videoInfo.durationMs) throw Error('片段超出录制范围');
    report.durationMs = report.videoInfo.durationMs;
    report.rawSHA256 = await digest(video);
  }
  await mkdir(out, { mode: 0o700 });
  delete report.video;
  if (video && evidence !== 'screenshots') {
    report.video = 'review.mp4';
    const dest = join(out, report.video);
    // 仅复制首条视频流，保留帧时序并去掉音轨、章节与元数据。
    await exec('ffmpeg', [
      '-nostdin',
      '-v',
      'error',
      '-n',
      '-protocol_whitelist',
      'file',
      '-f',
      'mov',
      '-i',
      video,
      '-map',
      '0:v:0',
      '-an',
      '-map_metadata',
      '-1',
      '-map_chapters',
      '-1',
      '-c:v',
      'copy',
      '-movflags',
      '+faststart',
      dest,
    ]);
    report.reviewSHA256 = await digest(dest);
    files.push(report.video);
  }
  for (const t of report.trials) {
    t.frames = [];
    if (evidence === 'video') continue;
    const mid = t.startMs + (t.shotMs ?? Math.floor((t.endMs - t.startMs) / 2));
    const frames = video
      ? [
          ['before', t.startMs],
          ['during', mid],
          ['after', Math.max(t.startMs, t.endMs - 60)],
        ]
      : t.screenshots.map((name, i) => [
          i === 0 ? 'before' : i === t.screenshots.length - 1 ? 'after' : String(i + 1),
          undefined,
          name,
        ]);
    for (const [phase, atMs, name] of frames) {
      const file = t.id + '-' + phase + '.png';
      const dest = join(out, file);
      if (video)
        await extract(
          video,
          dest,
          Math.min(atMs, Math.max(0, report.durationMs - Math.ceil(1000 / report.videoInfo.fps))),
        );
      else {
        const buf = await readFile(await localFile(root, name));
        if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw Error('截图需使用 PNG');
        await writeFile(dest, buf, { flag: 'wx' });
      }
      files.push(file);
      t.frames.push({ file, phase, atMs, sha256: await digest(dest) });
    }
    delete t.screenshots;
  }
  const { metadata, rawSHA256, reviewSHA256, ...view } = report;
  view.media = await reportMedia(out, files);
  view.evidence = true;
  if (metadata?.driver === 'devtools') view.context = 'Chrome DevTools MCP';
  if (metadata?.driver === 'playwright') view.context = 'Playwright';
  const path = join(out, 'index.html');
  await writeFile(path, fillPage(page, view));
  await writeFile(join(out, 'evidence.json'), JSON.stringify({ ...report, output: evidence }, null, 2));
  const manifest = cardDir ? await cards(page, view, out, cardDir) : {};
  return { report: path, ...manifest };
}
