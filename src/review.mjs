import { renderReview } from '@browser-review/player';
import { dataDir } from './browser.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { record } from './capture.mjs';

export const cardDir = join(dataDir, 'cards');
const exec = promisify(execFile);
// 在访问目标之前检查录制和交付工具，避免页面已执行写操作才发现缺依赖。
export async function preflight(plan) {
  const get = async (command, args) => {
    try {
      return (await exec(command, args, { timeout: 10000 })).stdout;
    } catch {
      throw Error('无法启动 ' + command + '，请检查本地安装');
    }
  };
  if (plan.evidence !== 'screenshots') {
    const [encoders] = await Promise.all([
      get('ffmpeg', ['-hide_banner', '-encoders']),
      get('ffprobe', ['-version']),
    ]);
    if (!encoders.includes('libx264 ')) throw Error('本机 FFmpeg 缺少 libx264 编码器');
  }
}
export async function render(dir, card = false, dest) {
  const { evidence } = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'));
  const out = dest ?? join(dir, card ? 'delivery' : 'preview');
  return renderReview({ dir, out, evidence, cardDir: card ? cardDir : undefined });
}
export async function runReview(plan, dir, { beforeRecord } = {}) {
  await preflight(plan);
  await mkdir(dirname(dir), { recursive: true, mode: 0o700 });
  const report = await record(plan, dir, beforeRecord);
  await writeFile(join(dir, 'settings.json'), JSON.stringify({ evidence: plan.evidence }), { flag: 'wx' });
  const checks = report.trials.flatMap((t) => t.checks);
  const counts = {};
  for (const { verdict } of checks) counts[verdict] = (counts[verdict] ?? 0) + 1;
  return { driver: plan.driver, counts, ...(await render(dir)) };
}
