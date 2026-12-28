import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoPlan } from '../src/capture.mjs';
import { readPlan, validate } from '../src/plan.mjs';

test('YAML、JSON 和命令行驱动选项解析为同一执行计划', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'plan-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plan = await readPlan(fileURLToPath(demoPlan));
  const file = join(dir, 'plan.json');
  await writeFile(file, JSON.stringify(plan));
  assert.deepEqual(await readPlan(file), plan);
  assert.equal((await readPlan(file, { driver: 'devtools' })).driver, 'devtools');
  const broken = join(dir, 'bad.yml');
  await writeFile(broken, 'title: a\ntitle: private-form-value');
  await assert.rejects(readPlan(broken), (err) => !err.message.includes('private-form-value'));
});
test('不执行无预期、非法 URL、伪造结论或不受支持的输入', async () => {
  const plan = await readPlan(fileURLToPath(demoPlan));
  for (const url of ['file:///settings', 'javascript:1', 'https://user:pw@example.org'])
    assert.throws(() => validate({ ...plan, url }));
  for (const step of [
    { checks: [] },
    { checks: [{ label: '跳过', verdict: '通过' }] },
    { actions: [{ evaluate: '1' }] },
    { actions: [{ click: '#a', zoom: 5 }] },
    { checks: [{ selector: '#a', label: '项' }] },
  ])
    assert.throws(() => validate({ ...plan, trials: [{ ...plan.trials[0], ...step }] }));
  assert.throws(() => validate({ ...plan, viewport: { width: 391, height: 844 } }));
});
