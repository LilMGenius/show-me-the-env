import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { contentHash, declarationHash, readApprovals } from '../../src/hooks/dispatch-trust.mjs';
import { matches, planHooks } from '../../src/hooks/dispatch-plan.mjs';

const KEY = 'demo@market:hooks/a.json:pre_tool_use:0:0';
const GUARD = { type: 'command', command: 'node "${PLUGIN_ROOT}/guard.js"', timeout: 10 };

// A Codex home with one plugin in two versions; `approve` writes what a person's approval in /hooks records.
function home(t, { hook = GUARD, matcher = '^Bash$', enabled = true, approve = true, state = 'enabled = false\n' } = {}) {
  const codexHome = mkdtempSync(join(tmpdir(), 'agenv-dispatch-'));
  t.after(() => rmSync(codexHome, { recursive: true, force: true }));
  const put = (file, text) => { mkdirSync(dirname(join(codexHome, file)), { recursive: true }); writeFileSync(join(codexHome, file), text); };
  for (const version of ['1.9.0', '1.10.0']) {
    const at = 'plugins/cache/market/demo/' + version + '/';
    put(at + '.codex-plugin/plugin.json', JSON.stringify({ name: 'demo', version, hooks: ['./hooks/a.json'] }));
    put(at + 'hooks/a.json', JSON.stringify({ hooks: { PreToolUse: [{ matcher, hooks: [hook] }] } }));
    put(at + 'guard.js', '// ' + version);
  }
  const root = join(codexHome, 'plugins/cache/market/demo/1.10.0');
  const approval = '\n[hooks.state."' + KEY + '"]\n' + state
    + (approve ? 'trusted_hash = "' + declarationHash('PreToolUse', matcher, hook) + '"\ntrusted_content_hash = "' + contentHash(root) + '"\n' : '');
  put('config.toml', '[plugins."demo@market"]\nenabled = ' + enabled + '\n' + approval);
  return { codexHome, root, put };
}
const plan = (codexHome, more = {}) => planHooks({ codexHome, event: 'PreToolUse', input: { tool_name: 'Bash' }, switchedOff: new Set([KEY]), verify: contentHash, ...more });

test('the declaration hash is the one Codex 0.180.0 records', () => {
  // omo 5.1.190's and agenv 0.138.0's approvals on the founder's machine, 2026-12-25.
  assert.equal(declarationHash('UserPromptSubmit', undefined, { type: 'command', command: 'x', commandWindows: 'cmd /c "${PLUGIN_ROOT}\\hook-dispatch\\run-hook.cmd" agenv-hooks heal codex --changed-only', timeout: 20, statusMessage: "agenv hooks: checking changed Codex plugin hooks" }), 'sha256:1fff56aa8f9ad3118987b0fc64b6647abd1cabb036d409f6c90de71e6f56cbf1');
});

test('an approved hook runs from the highest version, not the last name in the folder', (t) => {
  const { codexHome, root } = home(t);
  const { run, skipped } = plan(codexHome);
  assert.deepEqual(skipped, []);
  assert.equal(run.length, 1);
  assert.equal(run[0].root.replace(/\\/g, '/'), root.replace(/\\/g, '/'));
  assert.equal(run[0].timeout, 60, 'a guard gets time to start on a stalled machine');
  assert.equal(run[0].guard, true);
});

test('a hook nobody approved is skipped and named', (t) => {
  const { codexHome } = home(t, { approve: false });
  const { run, skipped } = plan(codexHome);
  assert.equal(run.length, 0);
  assert.match(skipped[0].reason, /not approved/);
});

test('files changed after the approval stop the hook until a person approves them again', (t) => {
  const { codexHome, put } = home(t);
  put('plugins/cache/market/demo/1.10.0/guard.js', '// someone else');
  const { run, skipped } = plan(codexHome);
  assert.equal(run.length, 0);
  assert.match(skipped[0].reason, /changed/);
});

test('a hook a person switched off stays off, and one still on in Codex is left to Codex', (t) => {
  const off = home(t);
  assert.deepEqual(plan(off.codexHome, { switchedOff: new Set() }), { run: [], skipped: [] });
  const on = home(t, { state: '' });
  assert.deepEqual(plan(on.codexHome), { run: [], skipped: [] });
});

test('a hook that only advises gets time to start on a full processor, and less than a guard', (t) => {
  const { codexHome, put } = home(t);
  const root = 'plugins/cache/market/demo/1.10.0/';
  const key = 'demo@market:hooks/recommending-a.json:pre_tool_use:0:0';
  put(root + '.codex-plugin/plugin.json', JSON.stringify({ name: 'demo', hooks: ['./hooks/recommending-a.json'] }));
  put(root + 'hooks/recommending-a.json', JSON.stringify({ hooks: { PreToolUse: [{ matcher: '^Bash$', hooks: [GUARD] }] } }));
  put('config.toml', '[plugins."demo@market"]\nenabled = true\n\n[hooks.state."' + key + '"]\nenabled = false\ntrusted_hash = "' + declarationHash('PreToolUse', '^Bash$', GUARD) + '"\ntrusted_content_hash = "' + contentHash(join(codexHome, root)) + '"\n');
  const { run } = plan(codexHome, { switchedOff: new Set([key]) });
  assert.deepEqual([run[0].guard, run[0].timeout], [false, 30]);
});

test('a disabled plugin runs nothing', (t) => {
  assert.deepEqual(plan(home(t, { enabled: false }).codexHome), { run: [], skipped: [] });
});

test('matchers select as Codex selects', () => {
  for (const matcher of [undefined, '', '*', 'Bash', 'Read|Bash', '^Bash$']) assert.equal(matches(matcher, ['Bash']), true, String(matcher));
  assert.equal(matches('Ba', ['Bash']), false);
  assert.equal(matches('^(apply_patch|Write)$', ['Bash']), false);
  assert.equal(matches('Edit', ['apply_patch', 'Write', 'Edit']), true);
});

test('approvals are read from both ways Codex quotes a key', () => {
  const read = readApprovals('[hooks.state."a:b"]\ntrusted_hash = "sha256:1"\nenabled = false\n[hooks.state.\'C:\\x:stop:0:0\']\ntrusted_hash = "sha256:2"\n[other]\ntrusted_hash = "sha256:3"\n');
  assert.deepEqual([...read], [['a:b', { trusted_hash: 'sha256:1', enabled: false }], ['C:\\x:stop:0:0', { trusted_hash: 'sha256:2' }]]);
});
