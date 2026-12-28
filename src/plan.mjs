import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { z } from 'zod';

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
export async function readPlan(file, overrides) {
  const raw = await readFile(file, 'utf8');
  const ext = extname(file).toLowerCase();
  if (!['.yaml', '.yml', '.json'].includes(ext)) throw Error('计划仅支持 YAML 或 JSON');
  let plan;
  try {
    if (ext === '.json') plan = JSON.parse(raw);
    else {
      // 插件接收结构化计划，仅兼容命令读取本地 YAML 文件时需要解析器。
      const { parseDocument } = await import('yaml');
      const doc = parseDocument(raw, { schema: 'core', resolveKnownTags: false, prettyErrors: false });
      if (doc.errors.length || doc.warnings.length) throw Error();
      plan = doc.toJS({ maxAliasCount: 0 });
    }
  } catch {
    throw Error('计划语法无效，请检查格式、重复键或 YAML 别名');
  }
  return validate(plan, overrides);
}
