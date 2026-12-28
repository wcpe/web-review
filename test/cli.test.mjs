import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };
import player from '../packages/review-player/package.json' with { type: 'json' };
import claude from '../plugins/browser-review/.claude-plugin/plugin.json' with { type: 'json' };
import plugin from '../plugins/browser-review/.codex-plugin/plugin.json' with { type: 'json' };
import mcp from '../plugins/browser-review/.mcp.json' with { type: 'json' };
import codex from '../plugins/browser-review/.codex-mcp.json' with { type: 'json' };

test('主命令、兼容命令、播放器与两端插件版本一致', () => {
  assert.equal(pkg.name, 'web-review');
  assert.equal(pkg.bin['web-review'], pkg.bin['browser-review']);
  assert.equal(plugin.version, pkg.version);
  assert.equal(claude.name, plugin.name);
  assert.equal(claude.version, pkg.version);
  assert.equal(player.version, pkg.version);
  assert.equal(pkg.dependencies[player.name], player.version);
  assert.equal(plugin.mcpServers, './.codex-mcp.json');
  assert.deepEqual(codex.mcpServers[plugin.name], { command: 'node', args: ['./runtime/server.mjs'], cwd: '.' });
  assert.deepEqual(mcp.mcpServers[plugin.name], {
    command: 'node',
    args: ['${CLAUDE_PLUGIN_ROOT}/runtime/server.mjs'],
  });
  const cli = fileURLToPath(new URL('../' + pkg.bin[pkg.name], import.meta.url));
  const run = (flag) => execFileSync(process.execPath, [cli, flag], { encoding: 'utf8' }).trim();
  assert.equal(run('--version'), pkg.version);
  assert.match(run('-h'), /web-review run PLAN/);
});
