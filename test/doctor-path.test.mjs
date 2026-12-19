import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commandAdapter, createRegistry } from '../src/adapters.mjs';
import { agenvOnPath } from '../src/diagnostics.mjs';
import { machine } from '../src/commands/context.mjs';
import { archiveRoot } from '../src/managers.mjs';
import { doctor } from '../src/commands/doctor.mjs';

// A PATH folder named agenv that holds no agenv program makes the name look installed while it resolves to nothing, so a skill that
// asks agenv --help first reads "missing" on a machine that has the engine in a checkout. doctor says so and names the fix.
const win = process.platform === 'win32';
const program = win ? 'agenv.cmd' : 'agenv';

test('a restored archive uses the local user default unless given an absolute install root', (t) => {
  const w = world(t);
  const local = path.join(os.homedir(), 'AppData', 'Local');
  const standard = path.join(win ? local : path.join(os.homedir(), '.local', 'share'), 'agenv', 'tools');
  const archive = (env) => archiveRoot(machine({ 'state-root': w.base }, env), 'git', '1.0');
  const expected = path.join(standard, 'git', 'v1.0');
  for (const AGENV_INSTALL_ROOT of ['', '   ', undefined]) {
    assert.equal(archive({ LOCALAPPDATA: local, AGENV_INSTALL_ROOT }), expected);
  }
  assert.equal(archive({ LOCALAPPDATA: path.join(w.base, 'another-profile', 'AppData', 'Local') }), expected);
  assert.equal(archive({ LOCALAPPDATA: '.' }), expected);
  assert.throws(() => archive({ AGENV_INSTALL_ROOT: './checkout' }), /AGENV_INSTALL_ROOT/);
  const custom = path.join(w.base, 'requested tools');
  assert.equal(archive({ AGENV_INSTALL_ROOT: custom }), path.join(custom, 'git', 'v1.0'));
});

function world(t) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'agenv-pathcheck-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const env = (...dirs) => ({ ...process.env, PATH: dirs.join(path.delimiter), Path: dirs.join(path.delimiter), AGENV_STATE_ROOT: path.join(base, 'state') });
  const dir = (...parts) => { const d = path.join(base, ...parts); mkdirSync(d, { recursive: true }); return d; };
  return { base, env, dir };
}

test('a folder named agenv on PATH with no agenv program in it is hollow, one with a program is not, and other folders are not looked at', async (t) => {
  const w = world(t);
  const hollow = w.dir('tools', 'agenv');
  const good = w.dir('good', 'agenv');
  writeFileSync(path.join(good, program), win ? '@echo off\r\n' : '#!/bin/sh\n', { mode: 0o755 });
  const other = w.dir('other', 'bin');
  const missing = path.join(w.base, 'gone', 'agenv');
  const found = await agenvOnPath({ env: w.env(hollow, good, other, missing), platform: process.platform });
  assert.deepEqual(found.hollow, [hollow]);
  assert.equal(found.resolves, true);
  const none = await agenvOnPath({ env: w.env(hollow, other), platform: process.platform });
  assert.deepEqual([none.hollow, none.resolves], [[hollow], false]);
});

test('doctor turns a hollow agenv folder on PATH into a problem that names the folder and the fix, and a clean PATH into none', async (t) => {
  const w = world(t);
  const hollow = w.dir('tools', 'agenv');
  const m = (env) => ({ ...machine({ 'state-root': path.join(w.base, 'state') }, env), env });
  const bad = await doctor({}, m(w.env(hollow)));
  assert.equal(bad.exitCode, 5);
  assert.ok(bad.problems.some((p) => p.includes(hollow) && /holds no agenv program/.test(p) && /references\/install\.md/.test(p)), bad.problems.join('\n'));
  const clean = await doctor({}, m(w.env(w.dir('other', 'bin'))));
  assert.ok(!clean.problems.some((p) => /holds no agenv program/.test(p)));
  assert.ok(clean.lines.some((l) => /agenv does not resolve by name/.test(l) && /npm link/.test(l)), clean.lines.join('\n'));
});

// A command that prints a version: an npm-style shim on Windows, a script with an absolute shebang elsewhere.
function makeTool(dir, name, version) {
  mkdirSync(path.join(dir, 'node_modules', name), { recursive: true });
  writeFileSync(path.join(dir, 'node_modules', name, 'cli.js'), 'console.log(' + JSON.stringify(name + ' version ' + version) + ')\n');
  if (win) return writeFileSync(path.join(dir, name + '.cmd'), '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\' + name + '\\cli.js" %*\r\n');
  writeFileSync(path.join(dir, name), '#!' + process.execPath + '\nconsole.log(' + JSON.stringify(name + ' version ' + version) + ')\n');
  chmodSync(path.join(dir, name), 0o755);
}

// A shell opened before an update keeps the PATH it started with, so doctor run there read the old
// release (or none) for a tool the update moved. It reads versions on the PATH a new terminal gets,
// which on Windows is the machine and user PATH the registry holds.
test('doctor reads a tool version on the PATH a new terminal gets, ahead of the shell it runs in', async (t) => {
  const w = world(t);
  const before = w.dir('old');
  const after = w.dir('new');
  makeTool(before, 'faketool', '1.0.0');
  makeTool(after, 'faketool', '2.0.0');
  const dataRoot = w.dir('profile');
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify({ tools: [{ id: 'faketool', version: '2.0.0' }] }));
  const env = { PATH: before, PATHEXT: '.COM;.EXE;.BAT;.CMD', SystemRoot: process.env.SystemRoot, AGENV_STATE_ROOT: path.join(w.base, 'state') };
  const registry = createRegistry([commandAdapter({ id: 'faketool', commands: ['faketool'] })]);
  // A disposable home is not this user's, so no PATH is read from the registry for it.
  const m = { ...machine({ 'state-root': path.join(w.base, 'state') }, env), env, registry, home: w.dir('home') };
  const inherited = await doctor({ 'data-root': dataRoot }, m);
  assert.ok(inherited.lines.some((l) => l.startsWith('faketool: runs 1.0.0')), inherited.lines.join('\n'));
  const fresh = await doctor({ 'data-root': dataRoot }, { ...m, freshPath: () => after });
  assert.ok(fresh.lines.some((l) => l.startsWith('faketool: runs 2.0.0')), fresh.lines.join('\n'));
});
