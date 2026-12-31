import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import nodeFs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { architectureOf, classifyManager, createRegistry, defineAdapter, commandAdapter, whichAll } from '../src/adapters.mjs';
import { builtinRegistry, inspect, loadSupport, supportCell, SUPPORT_STATUSES, OPERATIONS } from '../src/inventory.mjs';
import { orphanedInstallers, processTable } from '../src/diagnostics.mjs';
import { tmp } from './helpers/inventory.mjs';

const win = process.platform === 'win32';

// A command that prints a version: an npm-style shim on Windows, a script with an absolute
// shebang elsewhere, so PATH can hold nothing but the fixture directories.
function makeTool(dir, name, version, { brokenTarget = false } = {}) {
  mkdirSync(path.join(dir, 'node_modules', name), { recursive: true });
  const js = path.join(dir, 'node_modules', name, 'cli.js');
  if (!brokenTarget) writeFileSync(js, 'console.log(' + JSON.stringify(name + ' version ' + version) + ')\n');
  if (win) {
    writeFileSync(path.join(dir, name + '.cmd'), '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\' + name + '\\cli.js" %*\r\n');
    return path.join(dir, name + '.cmd');
  }
  const file = path.join(dir, name);
  writeFileSync(file, '#!' + process.execPath + '\nconsole.log(' + JSON.stringify(name + ' version ' + version) + ')\n');
  chmodSync(file, 0o755);
  return file;
}

function treeDigest(root) {
  const h = createHash('sha256');
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const f = path.join(d, e.name);
      const st = statSync(f);
      h.update(f + ':' + st.size + ':' + st.mtimeMs + ':' + st.mode);
      if (e.isDirectory()) walk(f); else h.update(readFileSync(f));
    }
  };
  walk(root);
  return h.digest('hex');
}

const envWith = (dirs) => ({ PATH: dirs.join(win ? ';' : ':'), PATHEXT: '.COM;.EXE;.BAT;.CMD', SystemRoot: process.env.SystemRoot });

test('Windows portable command links resolve to a launchable file and keep PATH order', async (t) => {
  const root = tmp(t, 'portable-links');
  const dirs = Object.fromEntries(['broken', 'links', 'package', 'other'].map((name) => [name, path.join(root, name)]));
  for (const dir of Object.values(dirs)) mkdirSync(dir);
  const name = 'portable-tool.exe';
  const broken = path.join(dirs.broken, name);
  const link = path.join(dirs.links, name);
  const file = path.join(dirs.package, name);
  const other = path.join(dirs.other, name);
  writeFileSync(file, 'portable executable');
  writeFileSync(other, 'second executable');

  const stat = nodeFs.stat;
  const readlink = nodeFs.readlink;
  const unknown = Object.assign(new Error('Windows could not follow the link'), { code: 'UNKNOWN' });
  t.mock.method(nodeFs, 'stat', async (p, ...args) => {
    if (p === link || p === broken) throw unknown;
    return stat(p, ...args);
  });
  t.mock.method(nodeFs, 'readlink', async (p, ...args) => {
    if (p === link) return path.join('..', 'package', name);
    if (p === broken) return path.join('..', 'missing', name);
    return readlink(p, ...args);
  });

  const options = { platform: 'win32', env: { PATH: [dirs.broken, dirs.links, dirs.other, dirs.package].join(';'), PATHEXT: '.EXE' } };
  assert.deepEqual(await whichAll('portable-tool', options), [file, other]);
  options.env.PATH = dirs.broken;
  assert.deepEqual(await whichAll('portable-tool', options), []);
});

test('inventory is read-only and keeps installed, executable, reachable and authenticated apart', async (t) => {
  const home = tmp(t, 'home');
  const bin = path.join(home, 'bin');
  mkdirSync(bin);
  makeTool(bin, 'faketool', '4.5.6');
  const before = treeDigest(home);
  const registry = createRegistry([commandAdapter({ id: 'faketool', commands: ['faketool'] })]);
  const r = await inspect({ registry, select: ['faketool'], ctx: { env: envWith([bin]), platform: process.platform, home } });
  assert.equal(treeDigest(home), before);
  const tool = r.tools[0];
  assert.equal(tool.installed, true);
  assert.equal(tool.executable, true);
  assert.equal(tool.reachable, null);
  assert.equal(tool.authenticated, null);
  assert.equal(tool.route.version, '4.5.6');
  assert.equal(tool.route.ownership, 'user');
  assert.equal(r.status, 'satisfied');
});

test('collisions, unknown managers and unrunnable files are reported, never guessed', async (t) => {
  const root = tmp(t, 'routes');
  const a = path.join(root, 'a');
  const b = path.join(root, 'b');
  const c = path.join(root, 'c');
  for (const d of [a, b, c]) mkdirSync(d);
  makeTool(a, 'dup', '1.0.0');
  makeTool(b, 'dup', '2.0.0');
  const broken = makeTool(c, 'broken', '1.0.0', { brokenTarget: true });
  if (!win) chmodSync(broken, 0o000);
  const registry = createRegistry([commandAdapter({ id: 'dup', commands: ['dup'] }), commandAdapter({ id: 'broken', commands: ['broken'] }), commandAdapter({ id: 'absent', commands: ['absent-tool'] })]);
  const r = await inspect({ registry, select: ['dup', 'broken', 'absent'], ctx: { env: envWith([a, b, c]), platform: process.platform, home: root } });
  const by = Object.fromEntries(r.tools.map((x) => [x.id, x]));
  assert.deepEqual(by.dup.ambiguities.map((x) => x.kind).sort(), ['collision', 'unknown-manager']);
  assert.equal(by.dup.route.version, '1.0.0');
  assert.equal(by.dup.candidates.length, 2);
  assert.equal(by.broken.executable, false);
  assert.ok(by.broken.ambiguities.some((x) => ['inaccessible', 'not-executable'].includes(x.kind)));
  assert.deepEqual([by.absent.installed, by.absent.executable, by.absent.route], [false, false, null]);
});

test('an adapter that reads records runs only when selected by id', async () => {
  let reads = 0;
  const browser = defineAdapter({ id: 'browser', capabilities: ['browser-history'], detect: async () => { reads++; return { id: 'browser', installed: true }; } });
  const plain = defineAdapter({ id: 'plain', detect: async () => ({ id: 'plain', installed: true }) });
  const registry = createRegistry([browser, plain]);
  const broad = await inspect({ registry, gaps: true, ctx: {} });
  assert.equal(reads, 0);
  assert.deepEqual(broad.skipped.map((s) => s.id), ['browser']);
  assert.deepEqual(broad.tools.map((x) => x.id), ['plain']);
  await inspect({ registry, select: ['browser'], ctx: {} });
  assert.equal(reads, 1);
});

test('a failing adapter is named while the others complete, and the inventory fails', async () => {
  const denied = defineAdapter({ id: 'denied', detect: async () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); } });
  const fine = defineAdapter({ id: 'fine', detect: async () => ({ id: 'fine', installed: true, executable: true }) });
  const r = await inspect({ registry: createRegistry([denied, fine]), select: ['denied', 'fine', 'nope'], ctx: {} });
  assert.equal(r.status, 'failed');
  assert.equal(r.exitCode, 5);
  assert.deepEqual(r.failures.map((f) => [f.id, f.code]), [['denied', 'EACCES'], ['nope', 'unknown-adapter']]);
  assert.equal(r.tools.find((x) => x.id === 'fine').executable, true);
  assert.equal(r.tools.find((x) => x.id === 'denied').error.code, 'EACCES');
});

test('file headers name the architecture and real paths name the manager', () => {
  const pe = Buffer.alloc(0x100); pe.write('MZ'); pe.writeUInt32LE(0x80, 0x3c); pe.writeUInt32LE(0x4550, 0x80); pe.writeUInt16LE(0xaa64, 0x84);
  assert.equal(architectureOf(pe), 'arm64');
  const elf = Buffer.alloc(64); elf.writeUInt32BE(0x7f454c46, 0); elf[5] = 1; elf.writeUInt16LE(0x3e, 18);
  assert.equal(architectureOf(elf), 'x64');
  assert.equal(architectureOf(Buffer.from('#!/bin/sh\n')), 'script');
  assert.equal(classifyManager('D:\\Profiles\\x\\AppData\\Roaming\\npm\\node_modules\\a\\b.js'), 'npm');
  assert.equal(classifyManager('/opt/homebrew/bin/git'), 'homebrew');
  assert.equal(classifyManager('/tmp/somewhere/tool'), null);
});

test('every support cell resolves to a declared status and only clean-guest evidence verifies', async () => {
  const support = loadSupport();
  for (const id of (await builtinRegistry()).ids()) for (const os of support.os) for (const arch of support.arch) for (const operation of support.operations) {
    const cell = supportCell(support, { adapter: id, os, arch, operation });
    assert.ok(SUPPORT_STATUSES.includes(cell.status), id + os + arch + operation);
    if (cell.status === 'verified') assert.match(String(cell.evidence), /tier G|guest|\/live\b/i, id + os + operation);
  }
  assert.deepEqual(support.operations, OPERATIONS);
  assert.equal(supportCell(support, { adapter: 'gh', os: 'linux', arch: 'arm64', operation: 'install' }).status, 'unverified');
});

test('an installer whose launcher died is reported with its process identity', () => {
  const table = [
    { pid: 4, parentPid: 0, name: 'System' },
    { pid: 700, parentPid: 4, name: 'services.exe' },
    { pid: 900, parentPid: 700, name: 'msiexec.exe', commandLine: 'C:\\Windows\\system32\\msiexec.exe /V' },
    { pid: 1200, parentPid: 1100, name: 'UpdaterSetup.exe', path: 'C:\\Windows\\Temp\\UpdaterSetup.exe' },
    { pid: 1300, parentPid: 700, name: 'setup.exe' },
  ];
  assert.deepEqual(orphanedInstallers(table), [{ pid: 1200, name: 'UpdaterSetup.exe', parentPid: 1100, path: 'C:\\Windows\\Temp\\UpdaterSetup.exe' }]);
});

test('the Windows installer process scan is not applicable on Linux or macOS', async () => {
  for (const platform of ['linux', 'darwin']) {
    assert.equal((await processTable({ platform, env: {} })).status, 'not-applicable', platform);
  }
});
