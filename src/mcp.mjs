import { registerReviewTools } from '@browser-review/player/mcp';
import pkg from '../package.json' with { type: 'json' };
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { dataDir } from './browser.mjs';
import { schema } from './plan.mjs';
import { SetupError } from './runtime.mjs';
import { cardDir, render, runReview } from './review.mjs';

const runs = join(dataDir, 'runs');
const server = new McpServer({ name: 'browser-review', version: pkg.version });
function result(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
}
function error(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

export async function serve() {
  server.registerTool(
    'run_browser_review',
    {
      title: '浏览器可视化验收',
      description:
        '在独立 Chromium 中执行获授权的网页测试计划，录制当前页并返回本地预览和检查结果。输入会实际改变目标应用。只在本地示例使用 url=demo。检查未通过时也返回证据，不要自动重跑。',
      inputSchema: { plan: schema },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ plan }) => {
      const runId = randomUUID();
      const dir = join(runs, runId);
      try {
        await mkdir(runs, { recursive: true, mode: 0o700 });
        return result({ runId, ...(await runReview(plan, dir)) });
      } catch (cause) {
        if (cause instanceof SetupError) return error(cause.message);
        return error('采集或渲染未完成。请核实目标、依赖与本轮目录，不自动重复操作。' + dir);
      }
    },
  );
  server.registerTool(
    'create_browser_cards',
    {
      title: '生成已复核的浏览器验收卡片',
      description:
        '复核预览与隐私后，传入 run_browser_review 的 runId。默认将 report 同目录的 inline[].file 按顺序内联到对话中。仅当用户明确要求 MCP 卡片或宿主弹窗时调用 show_browser_review。',
      inputSchema: { runId: z.string().uuid() },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ runId }) => {
      try {
        return result(await render(join(runs, runId), true));
      } catch (cause) {
        if (cause instanceof SetupError) return error(cause.message);
        return error('请核对当前运行编号及本地报告。已存在的 delivery 不会被覆盖。');
      }
    },
  );
  registerReviewTools(server, cardDir);
  await server.connect(new StdioServerTransport());
}
