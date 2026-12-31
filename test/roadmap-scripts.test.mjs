import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

// agenv save and agenv load are the one capture and restore, so a PowerShell script under scripts/
// stays only with a reason and the condition under which it leaves, written in one row of the
// roadmap's "PowerShell scripts that remain" table; a script added without its row, or a row whose
// script is gone, fails here.
const ROOT = path.resolve(import.meta.dirname, '..');

function rows() {
  const road = readFileSync(path.join(ROOT, 'docs', 'ROADMAP.md'), 'utf8').replace(/\r\n/g, '\n');
  const section = road.split(/^## /m).find((s) => s.startsWith('PowerShell scripts that remain'));
  assert.ok(section, 'docs/ROADMAP.md has a "PowerShell scripts that remain" section');
  return new Map(section.split('\n').filter((l) => /^\| `scripts\//.test(l)).map((l) => l.split('|').map((c) => c.trim())).map((c) => [c[1].replace(/`/g, ''), { why: c[2], leaves: c[3] }]));
}

test('every PowerShell script under scripts/ has a row saying why it stays and when it leaves', () => {
  const all = readdirSync(path.join(ROOT, 'scripts'), { recursive: true }).map((f) => 'scripts/' + f.replaceAll('\\', '/')).filter((f) => f.endsWith('.ps1') && !f.endsWith('.test.ps1'));
  // The parts of scripts/maintain.ps1 stand in scripts/maintain/ and stay as long as it does, so its row covers them.
  const scripts = [...new Set(all.map((f) => f.split('/').slice(0, 2).join('/').replace(/(\.ps1)?$/, '.ps1')))];
  const table = rows();
  assert.deepEqual(scripts.filter((s) => !table.get(s)?.why || !table.get(s)?.leaves), [], 'scripts without a reason and a leaving condition');
  assert.deepEqual([...table.keys()].filter((k) => !scripts.includes(k)), [], 'rows naming a script that is gone');
});

// A contributor opens the path a roadmap row says its work lands in, so each one is there to open.
test('every path the roadmap says work lands in exists', () => {
  const work = readFileSync(path.join(ROOT, 'docs', 'ROADMAP.md'), 'utf8').split(/^## /m).find((s) => s.startsWith('Work'));
  const lands = work.split(/\r?\n/).filter((l) => /^\| \d+ \|/.test(l)).flatMap((l) => [...l.split('|').at(-2).matchAll(/`([^`]+)`/g)].map((m) => m[1])).filter((p) => /\/|\.(md|mjs|json)$/.test(p));
  assert.ok(lands.length > 0, 'the Work table names paths');
  assert.deepEqual(lands.filter((p) => !existsSync(path.join(ROOT, p))), []);
});

test('the restore entry runs agenv load and nothing else', () => {
  const code = readFileSync(path.join(ROOT, 'scripts', 'bootstrap.ps1'), 'utf8').replace(/<#[\s\S]*?#>/g, '').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
  const calls = [...code.matchAll(/(^|[\s(;])&\s*(\S+)/gm)].map((m) => m[2]);
  assert.deepEqual(calls, ['$node.Source'], 'bootstrap.ps1 starts one program');
  assert.match(code, /'bin' 'agenv\.mjs'\), 'load'/);
});

