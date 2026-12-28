import { createHash } from 'node:crypto';
import { readFile, lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const mimeType = 'text/html;profile=mcp-app';
const views = { card: 'ui://browser-review/card-v1.html', modal: 'ui://browser-review/modal-v1.html' };

export function registerReviewTools(server, cardDir) {
  for (const [name, uri] of Object.entries(views)) {
    server.registerResource('browser-review-' + name, uri, { mimeType }, async () => {
      const html =
        typeof BROWSER_REVIEW_TEMPLATE === 'undefined'
          ? await readFile(new URL('./review.html', import.meta.url), 'utf8')
          : BROWSER_REVIEW_TEMPLATE;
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
        '仅当用户明确要求 MCP 卡片或宿主弹窗时，传入已复核的单个 host[].reviewId。默认按 inline[].file 在对话内嵌入回放，无需调用本工具。',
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
        return {
          content: [{ type: 'text', text: '已加载浏览器验收卡片。宿主未展示时可使用清单中的内联回放。' }],
          structuredContent: { reviewId },
          _meta: { browserReview: JSON.parse(buf.toString('utf8')) },
        };
      } catch {
        return { isError: true, content: [{ type: 'text', text: '卡片不存在或已变化，请重新核对交付记录。' }] };
      }
    },
  );
}
