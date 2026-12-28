import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { cardParts } from './media.mjs';
export async function digest(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export function fillPage(page, view) {
  const html = page.replace(
    /(id="report">)\s*null\s*(<\/script>)/,
    (_, start, end) => start + JSON.stringify(view).replaceAll('<', '\\u003c') + end,
  );
  if (html === page) throw Error('模板缺少报告数据位置');
  return html;
}

// 仅明确要求交付时写入卡片区。保留画面、指针提示与复核文案，排除采集日志和磁盘路径。
export async function cards(page, view, out, dir) {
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
      console.warn((host ? '可选的 MCP 卡片不可用。' : '内联预览不完整，请使用完整报告。') + err.message);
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
