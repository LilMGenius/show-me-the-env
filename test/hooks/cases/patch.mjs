// What a heal writes into a Claude Code plugin and into settings.json.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addBom, assert, assertContains, assertLacks, hookMap, read, test, toCrlf } from '../harness.mjs';
import { MAP_FILE } from '../../../src/hooks/rules.mjs';
import { healthy, writeSettings } from '../staging.mjs';

test('CASE-07: a bash-prefixed .sh hook gets a descriptor', (sb) => {
  const plugin = sb.install('shScript', 'case07');
  sb.run('heal', 'claude');
  assertContains(join(plugin, 'hooks/hooks.json'), '_hooks/run-hook.cmd');
  const entry = hookMap(plugin).check;
  assert(entry.exec === 'bash' && entry.target === 'hooks/check.sh',
    'expected a bash descriptor for the script, got: ' + JSON.stringify(entry));
  healthy(sb, 'claude');
});

// The one fixture that is ever executed. Every other test proves the engine
// decided correctly; this proves the decision runs, through the whole real
// chain - cmd.exe, run-hook.cmd, run.mjs, bash, the plugin's own script - on
// this machine's PATH. A descriptor no dispatcher can execute would pass
// every assertion above it.
test('CASE-07: a patched .sh hook runs end to end', (sb) => {
  const plugin = sb.install('shScript', 'case07run');
  sb.run('heal', 'claude');
  const r = sb.exec(plugin, 'check');
  assert(r.status === 0, 'the dispatched hook should succeed: ' + JSON.stringify(r));
  assert(r.out === 'checked', 'and run the plugin\'s own script: ' + JSON.stringify(r));
});

test('CASE-09: a bare python3 hook is wrapped with a resolved interpreter', (sb) => {
  const python = sb.installPython();
  const plugin = sb.install('barePython', 'case09');
  sb.run('heal', 'claude');
  const entry = hookMap(plugin).x;
  assert(entry.target === 'hooks/x.py', 'the descriptor should still target the script: ' + JSON.stringify(entry));
  assert(entry.exec === python, 'and name the first python3 that runs, by its absolute path: ' + entry.exec);
  healthy(sb, 'claude');
});

test('CASE-21: with no working Python the hook degrades to a no-op', (sb) => {
  const plugin = sb.install('barePython', 'case21');
  sb.runWithoutPython('heal', 'claude');
  const entry = hookMap(plugin).x;
  assert(entry.disabled, 'expected a disabled descriptor, got: ' + JSON.stringify(entry));
  assert(!entry.target, 'and nothing left for run.mjs to start: ' + JSON.stringify(entry));
});

test('CASE-01: a BOM-corrupted hooks.json is sanitized before patching', (sb) => {
  const plugin = sb.install('shScript', 'case01');
  addBom(join(plugin, 'hooks/hooks.json'));
  sb.run('heal', 'claude');
  assertLacks(join(plugin, 'hooks/hooks.json'), '\uFEFF');
  assert(hookMap(plugin).check, 'the hook should still have been patched');
  healthy(sb, 'claude');
});

test('CASE-02: a CRLF hooks.json is normalized before patching', (sb) => {
  const plugin = sb.install('shScript', 'case02');
  toCrlf(join(plugin, 'hooks/hooks.json'));
  sb.run('heal', 'claude');
  assertLacks(join(plugin, 'hooks/hooks.json'), '\r\n');
  assert(hookMap(plugin).check, 'the hook should still have been patched');
  healthy(sb, 'claude');
});

test('CASE-05: the patched hooks.json is still valid JSON', (sb) => {
  const plugin = sb.install('shScript', 'case05');
  addBom(join(plugin, 'hooks/hooks.json'));
  toCrlf(join(plugin, 'hooks/hooks.json'));
  sb.run('heal', 'claude');
  const parsed = JSON.parse(read(join(plugin, 'hooks/hooks.json')));
  assert(parsed.hooks.PreToolUse[0].hooks[0].command.includes('run-hook.cmd'), 'the parsed command should be the patched one');
});

test('CASE-19: generated paths never contain a doubled slash', (sb) => {
  const plugin = sb.install('shScript', 'case19');
  sb.run('heal', 'claude');
  for (const file of ['hooks/hooks.json', join('_hooks', MAP_FILE)]) {
    assertLacks(join(plugin, file), '//');
    assertLacks(join(plugin, file), '\\\\');
  }
});

test('CASE-06: a v1 installed_plugins.json is enumerated too', (sb) => {
  const plugin = sb.install('shScript', 'case06');
  sb.downgradeRegistry();
  sb.run('heal', 'claude');
  assert(hookMap(plugin).check, 'a v1 registry should enumerate the same plugins');
});

test('CASE-12: only the registered install path is patched', (sb) => {
  sb.install('shScript', 'case12-active');
  const stale = sb.stage('shScript', 'case12-old-version');
  const before = read(join(stale, 'hooks/hooks.json'));
  sb.run('heal', 'claude');
  assert(read(join(stale, 'hooks/hooks.json')) === before, 'a cached version the registry does not list must be left alone');
  assert(!existsSync(join(stale, '_hooks')), 'and must not gain a hook directory');
});

test('CASE-13: a plugin update that reverts hooks.json is re-patched', (sb) => {
  const plugin = sb.install('shScript', 'case13');
  const hooks = join(plugin, 'hooks/hooks.json');
  sb.run('heal', 'claude');
  const patched = read(hooks);
  writeFileSync(hooks, read(hooks + '.bak'));   // what a /plugin update does
  sb.run('heal', 'claude');
  assert(read(hooks) === patched, 'the next run should restore the patch');
});

test('CASE-08: a missing-binary hook gets a dependency-checked descriptor', (sb) => {
  const plugin = sb.install('bareMissing', 'case08');
  sb.run('heal', 'claude');
  const entries = Object.values(hookMap(plugin));
  assert(entries.length === 1, 'expected exactly one entry, got: ' + JSON.stringify(entries));
  assert(entries[0].requires === 'wh-test-nonexistent-binary-xyz',
    'the dependency is re-checked at run time, not decided at patch time: ' + JSON.stringify(entries[0]));
  assert(entries[0].command.includes('--check'),
    'and the original command survives whole: ' + entries[0].command);
  healthy(sb, 'claude');
});

test('an already-healthy plugin is left untouched', (sb) => {
  const plugin = sb.install('shScript', 'idempotent');
  sb.run('heal', 'claude');
  const before = read(join(plugin, 'hooks/hooks.json'));
  const { out } = sb.run('heal', 'claude');
  assert(read(join(plugin, 'hooks/hooks.json')) === before, 'a second run should change nothing');
  assert(!out.includes('patched'), 'a second run should report no work: ' + out);
});

test('CASE-20: a backslash path in a settings.json hook is rewritten', (sb) => {
  writeSettings(sb, 'node C:\\Users\\<name>\\hook.js');
  sb.run('heal', 'claude');
  assertContains(sb.settingsFile, 'C:/Users/<name>/hook.js');
  assertLacks(sb.settingsFile, 'Users\\<name>');
  assert(existsSync(sb.settingsFile + '.agenv-hooks.bak'), 'the original settings.json should be backed up');
});

test('CASE-23: a bare interpreter in a settings.json hook gains an absolute path', (sb) => {
  writeSettings(sb, 'node C:/Users/<name>/hook.js');
  sb.run('heal', 'claude');
  const command = JSON.parse(read(sb.settingsFile)).hooks.SessionStart[0].hooks[0].command;
  assert(/^"[^"]+node[^"]*" /.test(command), 'expected a quoted absolute node, got: ' + command);
  assertContains(sb.settingsFile, 'C:/Users/<name>/hook.js');
});
