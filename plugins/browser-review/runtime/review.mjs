import { renderReview } from './player.mjs';
import { parseDocument, z } from './vendor.mjs';
import { extname, dirname, join } from 'node:path';
import { dataDir, record } from './capture.mjs';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { ensureMedia, SetupError } from './tools.mjs';

const label = z.string().trim().min(1).max(180);
const text = z.string().max(2000);
const ms = z.number().int().min(0).max(15000);
const size = z.number().int().min(320).max(2560).multipleOf(2);
const selector = z.union([
  z.string().trim().min(1).max(512),
  z.object({ role: z.string().regex(/^[a-z]+$/), name: label }).strict(),
]);
const zoom = z.number().min(1).max(3).optional();
const action = z.union([
  z.object({ click: selector, zoom }).strict(),
  z.object({ fill: selector, value: text, zoom }).strict(),
  z.object({ hover: selector, zoom }).strict(),
  z.object({ press: z.string().regex(/^[A-Za-z0-9+_-]{1,48}$/) }).strict(),
  z.object({ wait: selector }).strict(),
  z.object({ waitMs: ms }).strict(),
]);

// 单独的 label 表示需要人眼复核，未声明预期时不能自动报绿。
const check = z.union([
  z.object({ label }).strict(),
  z.object({ label, selector, visible: z.boolean() }).strict(),
  z.object({ label, selector, text: text.min(1) }).strict(),
  z.object({ label, selector, value: text }).strict(),
  z.object({ label, selector, checked: z.boolean() }).strict(),
]);
export const schema = z
  .object({
    title: label,
    url: z.string().refine((s) => {
      if (s === 'demo') return true;
      try {
        const url = new URL(s);
        return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
      } catch {
        return false;
      }
    }),
    summary: text.optional(),
    driver: z.enum(['playwright', 'devtools']).default('playwright'),
    evidence: z.enum(['both', 'screenshots', 'video']).default('both'),
    viewport: z.object({ width: size, height: size }).strict().default({ width: 1280, height: 720 }),
    timeoutMs: z.number().int().min(250).max(30000).default(5000),
    ready: selector.optional(),
    trials: z
      .array(
        z
          .object({
            label,
            actions: z.array(action).max(50).default([]),
            checks: z.array(check).min(1).max(50),
            settleMs: ms.default(550),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

export function validate(raw, overrides = {}) {
  const result = schema.safeParse({ ...raw, ...overrides });
  if (!result.success) {
    const issue = result.error.issues[0];
    throw Error('验收计划无效，请检查 ' + (issue.path.join('.') || '顶层字段') + '（' + issue.code + '）');
  }
  return result.data;
}

// MCP 只接收计划内容，不从工具参数解析本机路径。解析异常不能带出计划原文。
export function parsePlan(input, format, overrides) {
  if (typeof input !== 'string') return validate(input, overrides);
  let raw;
  try {
    if (format === '.json') raw = JSON.parse(input);
    else {
      const doc = parseDocument(input, { schema: 'core', resolveKnownTags: false });
      if (doc.errors.length || doc.warnings.length) throw Error();
      raw = doc.toJS({ maxAliasCount: 0 });
    }
  } catch {
    throw Error('计划语法无效，请检查格式、重复键或 YAML 别名');
  }
  return validate(raw, overrides);
}

export async function readPlan(file, overrides) {
  const ext = extname(file).toLowerCase();
  if (!['.json', '.yaml', '.yml'].includes(ext)) throw Error('计划仅支持 YAML 或 JSON');
  return parsePlan(await readFile(file, 'utf8'), ext, overrides);
}

export const runs = join(dataDir, 'runs');
export const cardDir = join(dataDir, 'cards');
const exec = promisify(execFile);
// 在访问目标之前检查录制和交付工具，避免页面已执行写操作才发现缺依赖。
export async function preflight(plan) {
  const get = async (command, args) => {
    try {
      return (await exec(command, args, { timeout: 10000 })).stdout;
    } catch {
      throw new SetupError('无法启动 ' + command + '，请检查本机媒体工具。未访问目标页面。');
    }
  };
  if (plan.evidence !== 'screenshots') {
    await ensureMedia();
    const [encoders] = await Promise.all([
      get('ffmpeg', ['-hide_banner', '-encoders']),
      get('ffprobe', ['-version']),
    ]);
    if (!encoders.includes('libx264 ')) throw new SetupError('本机 FFmpeg 缺少 libx264 编码器，未访问目标页面。');
  }
}
export async function render(dir, card = false, dest) {
  const { evidence } = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'));
  if (evidence !== 'screenshots') await ensureMedia();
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

// 已授权的本地集成可在录制前准备页面。MCP 不接收代码或浏览器会话。
export async function startReview(input, { beforeRecord } = {}) {
  const plan = parsePlan(input);
  const runId = randomUUID();
  const dir = join(runs, runId);
  try {
    return { runId, ...(await runReview(plan, dir, { beforeRecord })) };
  } catch (cause) {
    if (cause instanceof SetupError) throw cause;
    throw new Error('采集或渲染未完成。请核实本轮目录，不自动重复操作。' + dir, { cause });
  }
}
