import plugin from '../.codex-plugin/plugin.json' with { type: 'json' };
import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { McpServer, StdioServerTransport, z } from './vendor.mjs';
import { template } from './player.mjs';
import { SetupError } from './tools.mjs';
import { cardDir, runs, render, schema, startReview, parsePlan } from './review.mjs';

const server = new McpServer({ name: plugin.name, version: plugin.version });
function result(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
}
function error(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

async function serve() {
  server.registerTool(
    'run_browser_review',
    {
      title: '浏览器可视化验收',
      description:
        '在独立 Chromium 中执行获授权的网页测试计划，录制当前页并返回本地预览和检查结果。plan 支持对象、YAML 或 JSON 文本。validateOnly 为 true 时仅校验计划。只在本地示例使用 url=demo。检查未通过时也返回证据，不要自动重跑。',
      inputSchema: {
        plan: z.union([
          schema,
          z
            .string()
            .min(1)
            .max(1024 * 1024),
        ]),
        validateOnly: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ plan, validateOnly }) => {
      try {
        if (validateOnly) {
          const { driver, evidence, trials, viewport } = parsePlan(plan);
          return result({ driver, evidence, trials: trials.length, viewport });
        }
        return result(await startReview(plan));
      } catch (cause) {
        return error(cause.message);
      }
    },
  );
  server.registerTool(
    'create_browser_cards',
    {
      title: '生成已复核的浏览器验收卡片',
      description:
        '复核预览与隐私后传入 runId。仅在 defaultDisplay 为 inline 时按顺序展示可播放的 inline 视频。纯截图或视频不可用时只提供完整报告和证据链接，禁止展示截图卡片。',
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

const mimeType = 'text/html;profile=mcp-app';
const views = { card: 'ui://browser-review/card-v1.html', modal: 'ui://browser-review/modal-v1.html' };

function registerReviewTools(server, cardDir) {
  for (const [name, uri] of Object.entries(views)) {
    server.registerResource('browser-review-' + name, uri, { mimeType }, async () => {
      const html = await template();
      const text = html.replace('<body>', '<body data-host="' + name + '" data-modal="' + views.modal + '">');
      return {
        contents: [
          {
            uri,
            mimeType,
            text,
            _meta: { ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } } },
          },
        ],
      };
    });
  }
  server.registerTool(
    'show_browser_review',
    {
      title: '在 MCP 宿主中展示浏览器验收卡片',
      description:
        '仅当用户明确要求 MCP 视频卡片或宿主弹窗时，传入已复核的视频 host[].reviewId。旧截图卡片不再展示，请查看完整报告。',
      inputSchema: { reviewId: z.string().regex(/^[0-9a-f]{64}$/) },
      annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
      _meta: {
        ui: { resourceUri: views.card, visibility: ['model', 'app'] },
        'openai/outputTemplate': views.card,
        'openai/widgetAccessible': true,
      },
    },
    async ({ reviewId }) => {
      try {
        const path = join(cardDir, reviewId + '.json');
        const info = await lstat(path);
        if (!info.isFile() || info.size > 12 * 1024 * 1024 || (await realpath(path)) !== path) throw Error();
        const buf = await readFile(path);
        if (createHash('sha256').update(buf).digest('hex') !== reviewId) throw Error();
        const review = JSON.parse(buf.toString('utf8'));
        if (
          typeof review.video !== 'string' ||
          !/^data:video\/mp4;base64,.+/.test(review.video) ||
          review.media ||
          !Array.isArray(review.trials) ||
          !review.trials.length ||
          !review.trials.every((t) => Array.isArray(t.frames) && !t.frames.length)
        )
          return error('仅支持视频卡片，请查看完整报告和原始证据。');
        return {
          content: [{ type: 'text', text: '已加载浏览器验收卡片。宿主未展示时可使用清单中的内联回放。' }],
          structuredContent: { reviewId },
          _meta: { browserReview: review },
        };
      } catch {
        return { isError: true, content: [{ type: 'text', text: '卡片不存在或已变化，请重新核对交付记录。' }] };
      }
    },
  );
}

await serve();
