import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { browserEnv } from '../src/browser.mjs';

test('MCP 只将本轮编号转换为卡片，保留待核对并拒绝覆盖', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'browser-mcp-'));
  const client = new Client({ name: 'browser-review-test', version: '1' });
  t.after(async () => {
    await client.close();
    await rm(root, { recursive: true, force: true });
  });
  const chromeDir = join(chromium.executablePath(), '../../..');
  const env = {
    ...browserEnv(),
    HOME: root,
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? chromeDir,
  };
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], env }));
  const call = (name, args) => client.callTool({ name, arguments: args });
  const run = await call('run_browser_review', {
    plan: {
      title: '截图',
      url: 'demo',
      evidence: 'screenshots',
      trials: [{ label: '初始', checks: [{ label: '人工检查布局' }] }],
    },
  });
  assert(!run.isError, run.content[0].text);
  const { runId, counts, report } = run.structuredContent;
  assert.equal(counts['待核对'], 1);
  assert(report.startsWith(root));
  const preview = JSON.parse(await readFile(join(report, '../evidence.json')));
  assert.equal(preview.trials[0].frames.length, 2);
  const card = await call('create_browser_cards', { runId });
  assert(!card.isError, card.content[0].text);
  assert.equal(card.structuredContent.defaultDisplay, 'inline');
  assert.equal(card.structuredContent.inline[0].file, 'inline.html');
  assert.match(card.structuredContent.host[0].reviewId, /^[0-9a-f]{64}$/);
  const { reviewId } = card.structuredContent.host[0];
  const tool = (await client.listTools()).tools.find((t) => t.name === 'show_browser_review');
  const uri = tool._meta.ui.resourceUri;
  assert.equal(uri, 'ui://browser-review/card-v1.html');
  const html = (await client.readResource({ uri })).contents[0].text;
  assert(html.includes(`appInfo: { name: 'Browser Review', version: '${client.getServerVersion().version}' }`));
  const shown = await call(tool.name, { reviewId });
  assert.deepEqual(shown.structuredContent, { reviewId });
  assert.equal(shown._meta.browserReview.trials[0].checks[0].verdict, '待核对');
  assert(!JSON.stringify(shown).includes(root));
  assert((await call(tool.name, { reviewId: '0'.repeat(64) })).isError);
  const browser = await chromium.launch({ env: browserEnv() });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.evaluate((payload) => {
    window.openai = {
      toolResponseMetadata: payload._meta,
      toolOutput: payload.structuredContent,
      requestModal(opts) {
        window.modalRequest = opts;
        return false;
      },
    };
  }, shown);
  await page.setContent(html);
  await page.locator('#workspace.compact #screen').click();
  await page.locator('#items .check').waitFor();
  const request = await page.evaluate(() => window.modalRequest);
  assert.equal(request.params.reviewId, reviewId);
  assert.equal(request.template, 'ui://browser-review/modal-v1.html');
  const modal = (await client.readResource({ uri: request.template })).contents[0].text;
  const other = await browser.newPage();
  await other.evaluate(
    ({ request, shown }) => {
      window.openai = {
        toolInput: request.params,
        callTool: (name, params) => {
          if (name === 'show_browser_review' && params.reviewId === request.params.reviewId) return shown;
        },
      };
    },
    { request, shown },
  );
  await other.setContent(modal);
  await other.locator('#items .check').waitFor({ timeout: 5000 });
  assert.equal(await other.locator('#still').evaluate((img) => img.naturalWidth > 0), true);
  assert((await call('create_browser_cards', { runId })).isError);
  assert((await call('create_browser_cards', { runId: '../report' })).isError);
});
