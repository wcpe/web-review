#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };
import { readPlan } from './plan.mjs';
import { demoPlan } from './capture.mjs';
import { runReview, render, preflight } from './review.mjs';

async function main() {
  const {
    positionals: [command, file, ...extra],
    values,
  } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      driver: { type: 'string' },
      evidence: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.version) return console.log(pkg.version);
  if (!command || values.help)
    return console.log(`web-review ${pkg.version} · 网页可视化验收

  web-review demo --out DIR            运行本地示例
  web-review check PLAN                检查 YAML 或 JSON 计划和本机依赖
  web-review run PLAN --out DIR        在隔离浏览器中执行计划
  web-review preview DIR [--out NEW]   离线重建报告
  web-review cards DIR [--out NEW]     生成回放卡片，默认按 inline[].file 顺序嵌入对话
  web-review mcp                        启动 MCP 服务

采集选项  --driver playwright|devtools    --evidence both|screenshots|video
输出目录必须为新目录。分享前请检查录像、截图和文案中的敏感信息。`);
  const { out, ...overrides } = values;
  if (extra.length || (['mcp', 'demo'].includes(command) ? !!file : !file)) throw Error('请用 --help 检查参数');
  if (command === 'mcp') return (await import('./mcp.mjs')).serve();
  if (command === 'cards' || command === 'preview') {
    if (values.driver || values.evidence) throw Error('离线渲染沿用采集时的驱动与证据类型');
    const result = await render(resolve(file), command === 'cards', out ? resolve(out) : undefined);
    return console.log(JSON.stringify(result, null, 2));
  }
  if (!['run', 'check', 'demo'].includes(command)) throw Error('未知命令');
  const plan = await readPlan(file ?? fileURLToPath(demoPlan), overrides);
  if (command === 'check') {
    await preflight(plan);
    return console.log(
      JSON.stringify({
        driver: plan.driver,
        evidence: plan.evidence,
        trials: plan.trials.length,
        viewport: plan.viewport,
      }),
    );
  }
  if (!out) throw Error('请用 --out 指定新的目录');
  const result = await runReview(plan, resolve(out));
  console.log(JSON.stringify(result, null, 2));
  if (result.counts['失败']) process.exitCode = 2;
}
main().catch((err) => {
  console.error(err.message.split('\n')[0]);
  process.exitCode = 1;
});
