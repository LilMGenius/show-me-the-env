// The command a host is given, under every shell that may dispatch it, and the bash that runs the script behind it.
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assert, assertContains, dispatchThrough, hookMap, read, REPO, test } from '../harness.mjs';
import { isDispatchable, MAP_FILE } from '../../../src/hooks/rules.mjs';
import { eachHook, HOSTS } from '../../../src/hooks/hosts.mjs';
import { healthy, statusOf } from '../staging.mjs';

test('CASE-29: a PATH bash that cannot read Windows paths is refused', (sb) => {
  // where.exe stands in for a bash on PATH that cannot run the script. Name
  // resolution accepts it, so only the functional probe can reject it - and
  // WSL's launcher fails that same probe, because `test -f` on a Windows path
  // is false inside the guest. That is why the check is a probe and not a
  // blacklist of the two paths WSL happens to install to.
  const decoy = join(sb.dir, 'bash.exe');
  copyFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32/where.exe'), decoy);
  const refused = sb.dispatch('hello', { path: sb.dir });
  assert(refused.status === 0, 'a refusal is still fail-safe: ' + refused.status);
  assert(refused.err.includes('no bash that can run'), 'and it must say so: ' + refused.err);
  assert(refused.out === '', 'nothing should have run: ' + refused.out);

  rmSync(decoy);
  const dispatched = sb.dispatch('hello', { path: 'C:\\Program Files\\Git\\bin' });
  assert(dispatched.out === 'ran', 'a bash that can read the script must be used: ' + JSON.stringify(dispatched));
});

//
// Codex keeps the portable `command` and adds `commandWindows`. This guards
// the CASE-09-parity regression where a python hook exec'd the bare .py.

// Codex hooks name the root PLUGIN_ROOT, not CLAUDE_PLUGIN_ROOT.
const installCodexPython = (sb, name) => {
  const plugin = sb.install('barePython', name, 'codex');
  const hooks = join(plugin, 'hooks/hooks.json');
  writeFileSync(hooks, read(hooks).replace(/CLAUDE_PLUGIN_ROOT/g, 'PLUGIN_ROOT'));
  return { plugin, hooks };
};

test('CASE-28: a Codex python3 hook gains commandWindows and a real descriptor', (sb) => {
  const python = sb.installPython();
  const { plugin, hooks } = installCodexPython(sb, 'codexdemo');
  sb.run('heal', 'codex');
  assertContains(hooks, '"commandWindows"');
  assertContains(hooks, '"command"');
  const entry = hookMap(plugin, '_codex_hooks').x;
  assert(entry.target === 'hooks/x.py' && entry.exec === python,
    'a Codex python hook gets the same probed interpreter as Claude: ' + JSON.stringify(entry));
  healthy(sb, 'codex');
});

test('CASE-28: a deleted Codex descriptor is rebuilt from the backup', (sb) => {
  sb.installPython();
  const { plugin } = installCodexPython(sb, 'codexrebuild');
  sb.run('heal', 'codex');
  rmSync(join(plugin, '_codex_hooks', MAP_FILE));
  sb.run('heal', 'codex');
  const entry = hookMap(plugin, '_codex_hooks').x;
  assert(entry.target === 'hooks/x.py', 'the entry should be recreated: ' + JSON.stringify(entry));
});

// Every commandWindows in a hooks file, read as data rather than matched as
// text - the field is JSON-escaped, so backslashes do not survive a substring
// assertion intact.
const codexPatches = (file) =>
  [...eachHook(JSON.parse(read(file)))].map(({ hook }) => hook.commandWindows).filter(Boolean);

test('CASE-31: a Codex command opens with a token every dispatcher executes', (sb) => {
  const { hooks } = installCodexPython(sb, 'codexdispatch');
  sb.run('heal', 'codex');
  const generated = codexPatches(hooks);
  assert(generated.length > 0, 'heal should have written a commandWindows');
  for (const command of [...generated, ...codexPatches(join(REPO, 'hook-dispatch/codex-hooks.json'))]) {
    assert(isDispatchable(command, HOSTS.codex.dispatchers),
      'a leading quoted path is a PowerShell parse error: ' + command);
  }
  healthy(sb, 'codex');
});

test('CASE-31: a patch written before the prefix existed is re-derived', (sb) => {
  const { hooks } = installCodexPython(sb, 'codexstale');
  sb.run('heal', 'codex');
  writeFileSync(hooks, read(hooks).replace(/cmd \/c /g, ''));
  sb.run('heal', 'codex');
  for (const command of codexPatches(hooks)) {
    assert(/^cmd \/c /.test(command), 'a stale patch should be rewritten, got: ' + command);
  }
});

// The class behind CASE-31: a host declares the shells that may dispatch what
// it emits, and the reference the engine generates has to run under all of
// them. Proven by executing it rather than by matching its text, and only
// against shells that come from Windows itself, so the gate means the same
// thing on any Windows machine rather than on the one that ran it.
test('CASE-31: every host emits a reference its own dispatchers can run', (sb) => {
  // A space in the plugin root - the case the rejected short-path fix lost.
  const root = join(sb.dir, 'plugin root');

  for (const host of Object.values(HOSTS)) {
    const hookDir = join(root, host.hookDir);
    mkdirSync(hookDir, { recursive: true });
    // Exits non-zero when it receives no argument, so a pass proves the
    // arguments arrived rather than merely that some shell started.
    writeFileSync(join(hookDir, 'run-hook.cmd'),
      '@echo off\r\nif "%~1"=="" exit /b 9\r\necho ran %*\r\nexit /b 0\r\n');

    const command = host.hookRef('probe', '--flag').replace(/\$\{\w*PLUGIN_ROOT\}/g, root);
    for (const shell of host.dispatchers) {
      for (const r of dispatchThrough(shell, command)) {
        assert(r.status === 0, host.id + ' emits a command ' + r.name + ' cannot run: '
          + command + '\n        ' + r.out);
      }
    }
  }
});

// The user layer, replayed from the form that failed on 2026-12-02: a hook in
// ~/.codex/hooks.json opening with a quoted node.exe, which cmd.exe runs and
// Codex's PowerShell session shell rejects with a ParserError, exit 1, before
// node starts. Proven by running the repaired command under every shell Codex
// may dispatch it through.
test('CASE-31: a user hooks.json command opening with a quoted path runs under every shell after patch', (sb) => {
  sb.install('shScript', 'case31user', 'codex');
  const script = join(sb.dir, 'user hook', 'gate-hook.mjs').replace(/\\/g, '/');
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, "console.log('gate ran ' + process.argv.slice(2).join('|'));\n");
  const command = '"' + process.execPath.replace(/\\/g, '/') + '" "' + script + '" --flag';
  const file = join(sb.home, '.codex/hooks.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command, timeout: 10 }] }] },
  }, null, 2));
  assert(dispatchThrough('powershell', command).every((r) => r.status !== 0),
    'the replayed form should fail under PowerShell before the repair');

  const status = statusOf(sb, 'codex');
  assert(status.includes('quoted_command') && !status.includes('healthy'),
    'status must name the user hook and not call the host healthy, got:\n' + status);

  const patched = sb.run('patch', 'codex').out;
  assert(patched.includes('trust them again in /hooks'), 'patch must say the changed file needs trusting again:\n' + patched);
  assert(patched.split('after repair')[1]?.includes('healthy'), 'and be healthy after repair:\n' + patched);
  const hook = JSON.parse(read(file)).hooks.UserPromptSubmit[0].hooks[0];
  assert(hook.command === command, 'the portable command must stay as written, got: ' + hook.command);
  for (const shell of HOSTS.codex.dispatchers) {
    for (const r of dispatchThrough(shell, hook.commandWindows)) {
      assert(r.status === 0 && r.out.includes('gate ran --flag'),
        r.name + ' cannot run the repaired command ' + hook.commandWindows + '\n        ' + r.out);
    }
  }
  assert(!sb.run('patch', 'codex').out.includes('/hooks'), 'a repaired file needs no second repair');
});

test('CASE-31: a quoted-path hook inline in config.toml is reported, never rewritten', (sb) => {
  sb.install('shScript', 'case31toml', 'codex');
  const toml = join(sb.home, '.codex/config.toml');
  mkdirSync(dirname(toml), { recursive: true });
  const body = [
    '[[hooks.PreToolUse]]', 'matcher = "^Bash$"', '',
    '[[hooks.PreToolUse.hooks]]', 'type = "command"',
    'command = "\\"C:/Program Files/nodejs/node.exe\\" \\"C:/hooks/pre.mjs\\""', '',
  ].join('\n');
  writeFileSync(toml, body);
  const out = sb.run('patch', 'codex').out;
  assert(read(toml) === body, 'hook repair must never write config.toml (CASE-33)');
  assert(/quoted_command\s+config\.toml line 4\s+edit by hand: commandWindows = "cmd --% \/d \/s \/c/.test(out),
    'patch must name the inline hook and the command to set, got:\n' + out);
});
