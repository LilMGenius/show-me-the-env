// What a check finds after patching, and the repair of a wrapper that is missing, stale or broken.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, assertContains, assertLacks, hookMap, read, REPO, test } from '../harness.mjs';
import { DISPATCHER_FILES, MAP_FILE } from '../../../src/hooks/rules.mjs';
import { healthy, statusOf } from '../staging.mjs';

test('CASE-15: verify reports what the scanner cannot see', (sb) => {
  sb.install('recursiveWrapper', 'case15');
  const out = statusOf(sb);
  assert(!out.includes('incompatible'), 'the scanner sees an already-patched command, so it reports nothing: ' + out);
  assert(out.includes('recursive_wrapper'), 'verify is the pass that must catch it: ' + out);
});

test('CASE-16: a missing hook entry is rebuilt from hooks.json.bak', (sb) => {
  const plugin = sb.install('entryMissing', 'case16');
  assert(!existsSync(join(plugin, '_hooks', MAP_FILE)), 'fixture should start with no descriptor at all');
  sb.run('heal', 'claude');
  const entry = hookMap(plugin)['my-hook'];
  assert(entry.exec === 'bash' && entry.target === 'hooks/my-hook.sh',
    'expected the pre-patch command recovered: ' + JSON.stringify(entry));
  healthy(sb, 'claude');
});

test('CASE-22: a self-recursive script is neutralized to a no-op', (sb) => {
  const plugin = sb.install('recursiveWrapper', 'case22');
  const script = join(plugin, 'hooks/broken-hook.py');
  assertContains(script, 'python3 broken-hook.py');
  sb.run('heal', 'claude');
  // Measured, not assumed: the obvious "#!/bin/bash\\nexit 0" is a SyntaxError
  // under both interpreters the symptom names, so it left the hook broken.
  assert(read(script) === '#!/bin/sh\n',
    'expected the body that is a no-op under sh, python and node alike, got: ' + JSON.stringify(read(script)));
  healthy(sb, 'claude');
});

test('CASE-24: an entry naming the interpreter is rebuilt from the backup', (sb) => {
  const plugin = sb.install('brokenWrapper', 'case24');
  assert(hookMap(plugin)['session-start'].target === 'bash', 'fixture should start pointing at the interpreter');
  sb.run('heal', 'claude');
  const entry = hookMap(plugin)['session-start'];
  assert(entry.target === 'hooks/session-start.sh', 'expected the real script back: ' + JSON.stringify(entry));
  healthy(sb, 'claude');
});

test('CASE-17: an unparseable hooks.json is reported, not swallowed', (sb) => {
  sb.install('invalidJson', 'case17');
  const { out } = sb.run('heal', 'claude');
  assert(out.includes('not valid JSON'), 'the failure must reach stderr: ' + out);
  assert(statusOf(sb).includes('json_invalid'), 'and must still be reported afterwards');
});

test('CASE-27: a stale run-hook.cmd is refreshed from the shipped template', (sb) => {
  const plugin = sb.install('shScript', 'case27');
  const cmd = join(plugin, '_hooks/run-hook.cmd');
  mkdirSync(join(plugin, '_hooks'), { recursive: true });
  writeFileSync(cmd, '@echo off\nrem STALE\n');
  sb.run('heal', 'claude');
  assertLacks(cmd, 'STALE');
  assertContains(cmd, 'WH_NODE_EXE');
  // The dispatcher is two files now, and a refresh that moved only one of them
  // would leave a batch half starting a run.mjs that is missing or older.
  assertContains(join(plugin, '_hooks/run.mjs'), read(join(REPO, 'hook-dispatch/run.mjs')));
});

test('CASE-27: a stale dispatcher is caught by verify when setup never runs', (sb) => {
  const plugin = sb.install('staleDispatcher', 'case27stale');
  // Nothing about this plugin is incompatible, so the patcher walks past it and
  // the refresh in setup never happens. Reporting it is verify\'s job alone, and
  // the read-only status path has to see it too or the machine looks healthy.
  const before = statusOf(sb);
  assert(before.includes('cmd_missing'), 'status must report the stale dispatcher: ' + before);
  sb.run('heal', 'claude');
  assertContains(join(plugin, '_hooks/run.mjs'), read(join(REPO, 'hook-dispatch/run.mjs')));
  assertContains(join(plugin, '_hooks/run-hook.cmd'), read(join(REPO, 'hook-dispatch/run-hook.cmd')));
  healthy(sb, 'claude');
});

test('CASE-34: heal removes the wrappers the descriptor map replaced', (sb) => {
  const plugin = sb.install('orphanWrapper', 'case34');
  const before = statusOf(sb);
  assert(before.includes('wrapper_orphan'), 'status must report a file nothing dispatches: ' + before);

  sb.run('heal', 'claude');
  const left = readdirSync(join(plugin, '_hooks')).sort().join(',');
  assert(left === [...DISPATCHER_FILES, MAP_FILE].sort().join(','),
    'the hook directory should hold only what hook repair owns, got: ' + left);
  healthy(sb, 'claude');
});

test('CASE-34: a hooks.json that will not parse prunes nothing', (sb) => {
  const plugin = sb.install('orphanWrapper', 'case34guard');
  const hooks = join(plugin, 'hooks/hooks.json');
  writeFileSync(hooks, read(hooks).replace(/}\n$/, ''));
  sb.run('heal', 'claude');
  assert(existsSync(join(plugin, '_hooks/session-start')),
    'an unknown reachable set must leave every file where it is');
});
