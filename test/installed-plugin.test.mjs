import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chromium } from 'playwright';
import { browserEnv } from '../src/browser.mjs';
import pkg from '../package.json' with { type: 'json' };
import lock from '../src/tools-lock.json' with { type: 'json' };
import npmLock from '../package-lock.json' with { type: 'json' };

test('驱动版本和摘要与项目锁文件一致', () => {
  for (const name of ['chrome-devtools-mcp', 'playwright-core']) {
    const meta = npmLock.packages['node_modules/' + name];
    for (const key of ['version', 'resolved', 'integrity']) assert.equal(lock[name][key], meta[key]);
  }
});

test('只复制市场子目录，无 CLI 启动，离线复用 npx 中的两个驱动并生成卡片', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'browser-review-installed-'));
  const plugin = join(root, 'plugin with spaces');
  const source = fileURLToPath(new URL('../plugins/browser-review/', import.meta.url));
  const client = new Client({ name: 'plugin-test', version: '1' });
  t.after(async () => {
    await client.close();
    await rm(root, { recursive: true, force: true });
  });
  await cp(source, plugin, { recursive: true });
  const config = JSON.parse(await readFile(join(plugin, '.codex-mcp.json'))).mcpServers['browser-review'];
  const cache = join(root, 'npm');
  const env = {
    HOME: root,
    USERPROFILE: root,
    PATH: join(root, 'empty'),
    NODE_PATH: '',
    WEB_REVIEW_OFFLINE: '1',
    npm_config_cache: cache,
    LD_LIBRARY_PATH: browserEnv().LD_LIBRARY_PATH ?? '',
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(chromium.executablePath(), '../../..'),
  };
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: config.args,
      cwd: resolve(plugin, config.cwd),
      env,
    }),
  );
  const call = (name, args) => client.callTool({ name, arguments: args });
  assert.equal(client.getServerVersion().version, pkg.version);
  assert.equal((await client.listTools()).tools.length, 3);
  const plan = {
    title: '离线测试',
    url: 'demo',
    evidence: 'screenshots',
    trials: [
      {
        label: '筛选',
        actions: [{ click: { role: 'button', name: '待办' } }],
        checks: [{ label: '两项待办', selector: '#count', text: '2 项' }],
      },
    ],
  };
  // 插件不应隐式依赖仓库的 node_modules。模拟 npx 下载后的缓存布局。
  const modules = join(cache, '_npx', '0000000000000001', 'node_modules');
  await mkdir(modules, { recursive: true });
  for (const name of ['chrome-devtools-mcp', 'playwright-core']) {
    const dir = fileURLToPath(new URL('../node_modules/' + name, import.meta.url));
    await symlink(dir, join(modules, name), 'junction');
  }
  for (const driver of ['playwright', 'devtools']) {
    const run = await call('run_browser_review', { plan: { ...plan, driver } });
    assert(!run.isError, run.content[0].text);
    const { runId, counts, report } = run.structuredContent;
    assert.equal(counts['通过'], 1);
    const evidence = JSON.parse(await readFile(join(report, '../evidence.json')));
    assert.equal(evidence.metadata.tools.includes('click_at'), driver === 'devtools');
    const cards = await call('create_browser_cards', { runId });
    assert(!cards.isError, cards.content[0].text);
    assert.equal(cards.structuredContent.defaultDisplay, 'inline');
    assert.equal(cards.structuredContent.inline.length, 1);
    const shown = await call('show_browser_review', { reviewId: cards.structuredContent.host[0].reviewId });
    assert.equal(shown._meta.browserReview.trials[0].frames.length, 2);
  }
  assert(!existsSync(join(plugin, 'node_modules')));
  assert(!existsSync(join(root, '.cache/browser-review')));
});
