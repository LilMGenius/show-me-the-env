// The files hook repair ships and cannot repair for itself.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { assert, assertContains, assertLacks, read, REPO, test } from '../harness.mjs';
import { MAP_FILE } from '../../../src/hooks/rules.mjs';
import { eachHook } from '../../../src/hooks/hosts.mjs';

// A broken manifest means the engine never dispatches. `timeout` is in SECONDS
// for both hosts, and shipped once as 60000 - not a wider safety margin but the
// absence of one, since a hung run would have hung the session for 16 hours.
test('the shipped hook manifests declare timeouts in seconds', () => {
  for (const name of ['hook-dispatch/hooks.json', 'hook-dispatch/codex-hooks.json']) {
    const raw = read(join(REPO, name));
    assert(!raw.startsWith('\uFEFF'), name + ' must not carry a BOM');
    for (const [, value] of raw.matchAll(/"timeout":\s*(\d+)/g)) {
      assert(Number(value) <= 600, name + ' timeout ' + value + ' is not seconds');
    }
  }
});

// The hooks of hook repair ship from the agenv plugin at the repository root, so each hook command
// names its dispatcher under hook-dispatch of that root, and the root's manifests name these hook files.
test('the agenv plugin at the repository root ships the hooks, and every hook command names a file it carries', () => {
  const pluginRoot = REPO;
  const manifests = { 'hook-dispatch/hooks.json': '.claude-plugin/plugin.json', 'hook-dispatch/codex-hooks.json': '.codex-plugin/plugin.json' };
  for (const [name, manifest] of Object.entries(manifests)) {
    const declared = JSON.parse(read(join(pluginRoot, manifest))).hooks;
    assert(declared === './' + name, manifest + ' must declare ' + name + ', got ' + declared);
    for (const { hook } of eachHook(JSON.parse(read(join(REPO, name))))) {
      for (const command of [hook.command, hook.commandWindows].filter(Boolean)) {
        const file = command.match(/\$\{(?:CLAUDE_)?PLUGIN_ROOT\}([^"]+)"/)?.[1];
        assert(file && existsSync(join(pluginRoot, file)), name + ': ' + command + ' names no file the plugin carries');
      }
    }
  }
});

// hooks/run.mjs ships alone into foreign plugins, so it cannot import the
// name of the descriptor file it reads. That copy is deliberate; this is what
// stops it drifting from the module that owns the name.
test('the shipped dispatcher reads the descriptor file src/rules.mjs names', () => {
  assertContains(join(REPO, 'hook-dispatch/run.mjs'), "join(HOOK_DIR, '" + MAP_FILE + "'");
});

test('CASE-03: the repo pins LF, and the files bash executes carry no CRLF', () => {
  assertContains(join(REPO, '.gitattributes'), '* text=auto eol=lf');
  for (const name of ['hook-dispatch/run-hook.cmd']) {
    assertContains(join(REPO, '.gitattributes'), name + ' text eol=lf');
    assertLacks(join(REPO, name), '\r\n');
  }
});

test('CASE-17: no blanket error suppression in the engine', () => {
  for (const file of readdirSync(join(REPO, 'src/hooks'))) {
    assertLacks(join(REPO, 'src/hooks', file), '|| true');
  }
});
