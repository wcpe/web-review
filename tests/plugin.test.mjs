import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client, StdioClientTransport } from '../runtime/vendor.mjs';
import { browserEnv } from '../runtime/capture.mjs';
import { browserTools, browserOptions } from '../runtime/tools.mjs';
import pluginInfo from '../.codex-plugin/plugin.json' with { type: 'json' };
import claude from '../.claude-plugin/plugin.json' with { type: 'json' };
import mcp from '../.mcp.json' with { type: 'json' };
import codex from '../.codex-mcp.json' with { type: 'json' };
import lock from '../runtime/tools-lock.json' with { type: 'json' };
import marketplace from '../.agents/plugins/marketplace.json' with { type: 'json' };

const pluginRoot = fileURLToPath(new URL('../', import.meta.url));

test('本地市场以仓库根为插件入口，技能和图标均能直接解析', () => {
  const entry = marketplace.plugins.find((p) => p.name === pluginInfo.name);
  assert.deepEqual(entry.source, { source: 'local', path: './' });
  assert(existsSync(join(pluginRoot, pluginInfo.skills, 'browser-visual-acceptance/SKILL.md')));
  assert(existsSync(join(pluginRoot, pluginInfo.interface.logo)));
  assert(existsSync(join(pluginRoot, pluginInfo.interface.composerIcon)));
});

test('两个宿主都从仓库根启动同一插件，无独立命令行或 npm 工作区', () => {
  assert.equal(claude.name, pluginInfo.name);
  assert.equal(claude.version, pluginInfo.version);
  assert.equal(pluginInfo.mcpServers, './.codex-mcp.json');
  assert.deepEqual(codex.mcpServers[pluginInfo.name], {
    command: 'node',
    args: ['./runtime/server.mjs'],
    cwd: '.',
  });
  assert.deepEqual(mcp.mcpServers[pluginInfo.name], {
    command: 'node',
    args: ['${CLAUDE_PLUGIN_ROOT}/runtime/server.mjs'],
  });
  for (const file of [
    'package.json',
    'package-lock.json',
    'plugins/browser-review',
    'src/cli.mjs',
    'packages/review-player',
  ]) {
    assert(!existsSync(join(pluginRoot, file)), file);
  }
});

test('自动准备的工具限定版本、来源和完整性摘要', () => {
  for (const [name, spec] of Object.entries(lock)) {
    assert.match(spec.version, /^\d+\.\d+\.\d+$/);
    assert.equal(
      spec.resolved,
      'https://registry.npmjs.org/' + name + '/-/' + name.split('/').at(-1) + '-' + spec.version + '.tgz',
    );
    assert.match(spec.integrity, /^sha512-[A-Za-z0-9+/]+=*$/);
  }
});

test('独立安装离线复用两个驱动，纯截图交付仅保留报告和证据', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'browser-review-installed-'));
  const plugin = join(root, 'plugin with spaces');
  const client = new Client({ name: 'plugin-test', version: '1' });
  t.after(async () => {
    await client.close();
    await rm(root, { recursive: true, force: true });
  });
  // 只复制插件必需的文件，排除本地依赖、验收数据和开发工具。
  for (const item of [
    '.codex-plugin',
    '.claude-plugin',
    '.codex-mcp.json',
    '.mcp.json',
    'assets',
    'runtime',
    'skills',
  ]) {
    await cp(join(pluginRoot, item), join(plugin, item), { recursive: true });
  }
  const config = JSON.parse(await readFile(join(plugin, '.codex-mcp.json'))).mcpServers['browser-review'];
  const cache = join(root, 'npm');
  const { chromium, core, binary } = await browserTools(true);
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
  assert.equal(client.getServerVersion().version, pluginInfo.version);
  assert.equal((await client.listTools()).tools.length, 3);
  const example = await readFile(join(plugin, 'skills/browser-visual-acceptance/assets/plan.yaml'), 'utf8');
  const checked = await call('run_browser_review', { plan: example, validateOnly: true });
  assert.deepEqual(checked.structuredContent, {
    driver: 'playwright',
    evidence: 'both',
    trials: 3,
    viewport: { width: 1280, height: 720 },
  });
  const invalid = await call('run_browser_review', { plan: 'title: a\ntitle: do-not-echo', validateOnly: true });
  assert(invalid.isError);
  assert(!JSON.stringify(invalid).includes('do-not-echo'));
  assert(!existsSync(join(root, '.local', 'share', 'browser-review', 'runs')));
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
  let devtools = dirname(binary);
  while (!existsSync(join(devtools, 'package.json')) && dirname(devtools) !== devtools)
    devtools = dirname(devtools);
  assert.equal(JSON.parse(await readFile(join(devtools, 'package.json'), 'utf8')).name, 'chrome-devtools-mcp');
  await symlink(core, join(modules, 'playwright-core'), 'junction');
  await symlink(devtools, join(modules, 'chrome-devtools-mcp'), 'junction');
  for (const driver of ['playwright', 'devtools']) {
    const run = await call('run_browser_review', {
      plan: driver === 'playwright' ? JSON.stringify({ ...plan, driver }) : { ...plan, driver },
    });
    assert(!run.isError, run.content[0].text);
    const { runId, counts, report } = run.structuredContent;
    assert.equal(counts['通过'], 1);
    const evidence = JSON.parse(await readFile(join(report, '../evidence.json')));
    assert.equal(evidence.metadata.tools.includes('click_at'), driver === 'devtools');
    const cards = await call('create_browser_cards', { runId });
    assert(!cards.isError, cards.content[0].text);
    assert.equal(cards.structuredContent.defaultDisplay, 'report');
    assert.deepEqual(cards.structuredContent.inline, []);
    assert.deepEqual(cards.structuredContent.host, []);
    const delivery = dirname(cards.structuredContent.report);
    assert(!existsSync(join(delivery, 'inline.html')));
    assert(!existsSync(join(delivery, 'card.html')));
    const saved = JSON.parse(await readFile(join(delivery, 'evidence.json')));
    assert.equal(saved.trials[0].frames.length, 2);
    for (const frame of saved.trials[0].frames) assert(existsSync(join(delivery, frame.file)));
  }
  assert(!existsSync(join(plugin, 'node_modules')));
  assert(!existsSync(join(root, '.cache/browser-review')));
});

test('从 Claude 配置启动同一个 MCP 服务，无需浏览器就能校验和回看', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'browser-review-claude-'));
  const config = mcp.mcpServers[pluginInfo.name];
  const client = new Client({ name: 'claude-plugin-test', version: '1' });
  t.after(async () => {
    await client.close();
    await rm(root, { recursive: true, force: true });
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: config.args.map((a) => a.replace('${CLAUDE_PLUGIN_ROOT}', pluginRoot)),
      cwd: root,
      env: { HOME: root, USERPROFILE: root, PATH: '', NODE_PATH: '', WEB_REVIEW_OFFLINE: '1' },
    }),
  );
  assert.equal(client.getServerVersion().version, claude.version);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'create_browser_cards',
    'run_browser_review',
    'show_browser_review',
  ]);
  const { contents } = await client.readResource({ uri: 'ui://browser-review/card-v1.html' });
  assert(contents[0].text.includes('data-host="card"'));
  const args = {
    plan: JSON.stringify({
      title: '仅校验',
      url: 'demo',
      trials: [{ label: '首屏', checks: [{ label: '检查' }] }],
    }),
    validateOnly: true,
  };
  const result = await client.callTool({ name: 'run_browser_review', arguments: args });
  assert.equal(result.structuredContent.trials, 1);
  assert(!existsSync(join(root, '.cache', 'browser-review')));
  // 即使旧截图卡片的内容摘要正确，也不能把它发给宿主。
  const cards = join(root, '.local', 'share', 'browser-review', 'cards');
  await mkdir(cards, { recursive: true });
  const payload = JSON.stringify({ trials: [{ frames: [{ file: 'data:image/png;base64,YQ==' }] }] });
  const reviewId = createHash('sha256').update(payload).digest('hex');
  await writeFile(join(cards, reviewId + '.json'), payload);
  const denied = await client.callTool({ name: 'show_browser_review', arguments: { reviewId } });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /仅支持视频卡片/);
  assert(!denied._meta?.browserReview);
});

test('MCP 只将本轮编号转换为卡片，保留待核对并拒绝覆盖', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'browser-mcp-'));
  const client = new Client({ name: 'browser-review-test', version: '1' });
  t.after(async () => {
    await client.close();
    await rm(root, { recursive: true, force: true });
  });
  const { core, chromium } = await browserTools(false);
  const chromeDir = join(chromium.executablePath(), '../../..');
  const env = {
    ...browserEnv(),
    HOME: root,
    USERPROFILE: root,
    NODE_PATH: dirname(core),
    WEB_REVIEW_OFFLINE: '1',
    PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? chromeDir,
  };
  const server = fileURLToPath(new URL('../runtime/server.mjs', import.meta.url));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env }));
  const call = (name, args) => client.callTool({ name, arguments: args });
  const run = await call('run_browser_review', {
    plan: {
      title: '视频回放',
      url: 'demo',
      evidence: 'both',
      trials: [{ label: '初始', checks: [{ label: '人工检查布局' }] }],
    },
  });
  assert(!run.isError, run.content[0].text);
  const { runId, counts, report } = run.structuredContent;
  assert.equal(counts['待核对'], 1);
  assert(report.startsWith(root));
  const preview = JSON.parse(await readFile(join(report, '../evidence.json')));
  assert.equal(preview.trials[0].frames.length, 3);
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
  assert.match(shown._meta.browserReview.video, /^data:video\/mp4;base64,/);
  assert.deepEqual(shown._meta.browserReview.trials[0].frames, []);
  assert.equal(shown._meta.browserReview.trials[0].checks[0].verdict, '待核对');
  assert(!JSON.stringify(shown).includes(root));
  assert((await call(tool.name, { reviewId: '0'.repeat(64) })).isError);
  const tools = await browserTools(false);
  const browser = await tools.chromium.launch({ env: browserEnv(), ...(await browserOptions(tools)) });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const legacy = await browser.newPage();
  await legacy.evaluate(() => {
    window.openai = {
      toolResponseMetadata: { browserReview: { trials: [{ frames: [{ file: 'data:image/png;base64,YQ==' }] }] } },
    };
  });
  await legacy.setContent(html);
  assert.match(await legacy.locator('#message').textContent(), /仅支持视频卡片/);
  assert(await legacy.locator('#workspace').isHidden());
  await legacy.close();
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
  await other.waitForFunction(() => document.querySelector('video')?.videoWidth > 0, null, { timeout: 5000 });
  assert(await other.locator('#still').isHidden());
  assert((await call('create_browser_cards', { runId })).isError);
  assert((await call('create_browser_cards', { runId: '../report' })).isError);
});
