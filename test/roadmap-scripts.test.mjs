import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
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
  const scripts = readdirSync(path.join(ROOT, 'scripts')).filter((f) => f.endsWith('.ps1') && !f.endsWith('.test.ps1')).map((f) => 'scripts/' + f);
  const table = rows();
  assert.deepEqual(scripts.filter((s) => !table.get(s)?.why || !table.get(s)?.leaves), [], 'scripts without a reason and a leaving condition');
  assert.deepEqual([...table.keys()].filter((k) => !scripts.includes(k)), [], 'rows naming a script that is gone');
});

test('the restore entry runs agenv load and nothing else', () => {
  const code = readFileSync(path.join(ROOT, 'scripts', 'bootstrap.ps1'), 'utf8').replace(/<#[\s\S]*?#>/g, '').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
  const calls = [...code.matchAll(/(^|[\s(;])&\s*(\S+)/gm)].map((m) => m[2]);
  assert.deepEqual(calls, ['$node.Source'], 'bootstrap.ps1 starts one program');
  assert.match(code, /'bin' 'agenv\.mjs'\), 'load'/);
});

