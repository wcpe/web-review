import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import plugin from '../.codex-plugin/plugin.json' with { type: 'json' };
import { z } from './vendor.mjs';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { reportMedia, videoInfo, cardParts } from './media.mjs';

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
  const page = await template();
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

export async function template() {
  const html = await readFile(new URL('./review.html', import.meta.url), 'utf8');
  return html.replace('__PLUGIN_VERSION__', plugin.version);
}

async function digest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function fillPage(page, view) {
  const html = page.replace(
    /(id="report">)\s*null\s*(<\/script>)/,
    (_, start, end) => start + JSON.stringify(view).replaceAll('<', '\\u003c') + end,
  );
  if (html === page) throw Error('模板缺少报告数据位置');
  return html;
}

// 仅明确要求交付时写入卡片区。保留画面、指针提示与复核文案，排除采集日志和磁盘路径。
async function cards(page, view, out, dir) {
  const source = {
    title: view.title,
    summary: view.summary,
    context: view.context,
    compact: true,
    durationMs: view.durationMs,
    video: view.video,
    trials: [],
  };
  for (const t of view.trials) {
    const { label, startMs, endMs, verdict, note } = t;
    const checks = t.checks.map(({ label, note, verdict, atMs }) => ({ label, note, verdict, atMs }));
    const cues = t.cues?.map(({ atMs, x, y, text, button, zoom, moveMs }) => ({
      atMs,
      x,
      y,
      text,
      button,
      zoom,
      moveMs,
    }));
    const frames = [];
    if (!view.video)
      for (const f of t.frames) frames.push({ file: f.file, name: f.file, phase: f.phase, atMs: f.atMs });
    source.trials.push({ label, startMs, endMs, verdict, note, checks, cues, frames });
  }
  const manifest = { defaultDisplay: 'inline', original: view.videoInfo, inline: [], host: [] };
  const limit = 1_000_000 - Buffer.byteLength(inlinePage(page, fillPage(page, {}))) - 1;
  for (const kind of ['inline', 'host']) {
    const host = kind === 'host',
      list = manifest[kind];
    try {
      if (host) await mkdir(dir, { recursive: true, mode: 0o700 });
      for await (const { result, startMs, endMs } of cardParts(
        out,
        source,
        host ? 12 * 1024 ** 2 : limit,
        view.media,
        view.videoInfo,
      )) {
        const file = (host ? 'card' : 'inline') + (list.length ? '-' + (list.length + 1) : '') + '.html';
        const html = fillPage(page, result);
        const item = { file, startMs, endMs, preview: !!result.preview, video: result.videoInfo };
        if (host) {
          const payload = JSON.stringify(result);
          const id = createHash('sha256').update(payload).digest('hex');
          const path = join(dir, id + '.json');
          try {
            await writeFile(path, payload, { flag: 'wx', mode: 0o600 });
          } catch (e) {
            if (e.code !== 'EEXIST' || !(await lstat(path)).isFile() || (await digest(path)) !== id) throw e;
          }
          await writeFile(join(out, file), html);
          item.reviewId = id;
        } else {
          const fragment = inlinePage(page, html);
          if (Buffer.byteLength(fragment) >= 1_000_000) throw Error('内联卡片超限');
          await writeFile(join(out, file), fragment);
        }
        list.push(item);
      }
    } catch (err) {
      if (host && !manifest.inline.length) throw err;
      list.length = 0;
      console.warn(host ? '可选的 MCP 卡片不可用。' : '内联预览不完整，请使用完整报告。');
    }
  }
  if (!manifest.inline.length) manifest.defaultDisplay = 'report';
  await writeFile(join(out, 'cards.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

function inlinePage(page, html) {
  // 聊天内联视图使用同一播放器。片段在独立的宿主沙箱运行，使用实际容器宽度。
  const css =
    page
      .split('<style>')[1]
      .split('</style>')[0]
      .replace(':root {', '#browser-inline-review {')
      .replace(/^(\s*)body\b/gm, '$1#browser-inline-review') +
    '\n#browser-inline-review{min-height:0;display:block;padding:0;background:transparent}';
  const body = html
    .split('<body>')[1]
    .split('</body>')[0]
    .replace('<script type="text/javascript">', '<script type="text/javascript">(()=>{')
    .replace(/<\/script>\s*$/, '})();</script>');
  return '<div id="browser-inline-review" data-host="inline"><style>' + css + '</style>' + body + '</div>';
}
