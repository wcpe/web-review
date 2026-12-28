import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pkg from '../package.json' with { type: 'json' };
import plugin from '../plugins/browser-review/.codex-plugin/plugin.json' with { type: 'json' };
import mcp from '../plugins/browser-review/.mcp.json' with { type: 'json' };

test('主命令、兼容命令和 Codex 插件共用同一入口及版本', () => {
  assert.equal(pkg.name, 'web-review');
  assert.equal(pkg.bin['web-review'], pkg.bin['browser-review']);
  assert.equal(plugin.version, pkg.version);
  assert.deepEqual(mcp.mcpServers[plugin.name], { command: pkg.name, args: ['mcp'] });
  const cli = fileURLToPath(new URL('../' + pkg.bin[pkg.name], import.meta.url));
  const run = (flag) => execFileSync(process.execPath, [cli, flag], { encoding: 'utf8' }).trim();
  assert.equal(run('--version'), pkg.version);
  assert.match(run('-h'), /web-review run PLAN/);
});
