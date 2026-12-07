import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { markdownBudget } from '../scripts/markdown-budget.mjs';

const checker = fileURLToPath(new URL('../scripts/markdown-budget.mjs', import.meta.url));

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'markdown-budget-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const git = (...args) => execFileSync('git', ['-c','user.name=fixture','-c','user.email=fixture@example.test','-c','commit.gpgsign=false','-c','core.hooksPath=none',...args],{cwd:dir,encoding:'utf8',windowsHide:true}).trim();
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});
    fs.writeFileSync(path.join(dir,file),text);
    git('add','--',file);
  };
  git('init','-q'); git('config','core.autocrlf','false');
  return {dir,put,commit:()=>{git('commit','-qm','fixture');return git('rev-parse','HEAD');}};
}

test('counts UTF-8 bytes and lines across every tracked Markdown extension', t => {
  const {dir,put} = fixture(t);
  put('docs/EXAMPLE.MD','가'.repeat(6666)+'x');
  put('AGENTS.md','x\n'.repeat(199));
  assert.deepEqual(markdownBudget(dir).notes,[]);
  put('docs/EXAMPLE.MD','가'.repeat(6666)+'xx');
  put('AGENTS.md','x\n'.repeat(200));
  put('WRITING.md','x\n'.repeat(500));
  assert.equal(markdownBudget(dir).notes.length,3);
});

test('an audited legacy baseline can only shrink and cannot be restored after removal', t => {
  const {dir,put,commit}=fixture(t);
  const config = bytes => JSON.stringify({legacy:bytes ? {'DESIGN.md':{bytes,lines:1}} : {}});
  put('DESIGN.md','x'.repeat(21000));const original=commit();
  put('.markdown-budget.json',config(21000));
  assert.deepEqual(markdownBudget(dir,original).notes,[]);
  const accepted=commit();
  put('DESIGN.md','x'.repeat(21500));put('.markdown-budget.json',config(21500));
  assert.match(markdownBudget(dir,accepted).notes.join(' '),/increased/);
  put('DESIGN.md','x'.repeat(20500));put('.markdown-budget.json',config(20500));
  assert.deepEqual(markdownBudget(dir,accepted).notes,[]);
  put('DESIGN.md','short');put('.markdown-budget.json',config(0));const resolved=commit();
  put('DESIGN.md','x'.repeat(20500));put('.markdown-budget.json',config(20500));
  assert.match(markdownBudget(dir,resolved).notes.join(' '),/list gained/);
});

test('only named raw records and generated views with a tracked generator are exempt', t => {
  const {dir,put}=fixture(t);
  put('snapshots/raw.md','x'.repeat(20001));put('views/table.md','x'.repeat(20001));put('render.mjs','export {};');
  const exceptions=[{kind:'verbatim',pattern:'snapshots/*.md',reason:'Preserve raw response.'},{kind:'generated',pattern:'views/table.md',reason:'Rebuilt from source.',generator:'render.mjs'}];
  put('.markdown-budget.json',JSON.stringify({exceptions}));
  const result=markdownBudget(dir);
  assert.deepEqual(result.notes,[]);assert.equal(result.info.length,2);
  put('docs/DESIGN.md','x'.repeat(20001));
  assert.match(markdownBudget(dir).notes.join(' '),/docs\/DESIGN.md/);
  exceptions[0].pattern='docs/*.md';put('.markdown-budget.json',JSON.stringify({exceptions}));
  assert.throws(()=>markdownBudget(dir),/snapshot path/);
});

test('a base a force push replaced is named and the legacy list is still held against the last commit', t => {
  const {dir,put,commit}=fixture(t);
  const config = bytes => JSON.stringify({legacy:{'DESIGN.md':{bytes,lines:1}}});
  put('DESIGN.md','x'.repeat(21000));commit();
  put('.markdown-budget.json',config(21000));commit();
  const gone='5226b5c87e4929bc28381b554455530718320478';
  const result=markdownBudget(dir,gone);
  assert.deepEqual(result.notes,[]);
  assert.match(result.info.join(' '),/5226b5c87e4929bc28381b554455530718320478 is not in this clone/);
  put('DESIGN.md','x'.repeat(21500));put('.markdown-budget.json',config(21500));
  assert.match(markdownBudget(dir,gone).notes.join(' '),/increased/);
});

test('the CI command uses the supplied base and fails on an increase', t => {
  const {dir,put,commit} = fixture(t);
  const setBudget = bytes => {
    put('DESIGN.md', 'x'.repeat(bytes));
    put('.markdown-budget.json', JSON.stringify({legacy: {'DESIGN.md': {bytes, lines: 1}}}));
  };
  put('DESIGN.md', 'x'.repeat(21000));
  const pushOrPrBase = commit();
  setBudget(20500);
  commit();
  setBudget(21000);
  commit();
  const run = base => spawnSync(process.execPath, [checker, dir, base], {encoding: 'utf8', windowsHide: true});
  const accepted = run(pushOrPrBase);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /legacy Markdown DESIGN\.md/);
  const missing = run('0123456789abcdef0123456789abcdef01234567');
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stdout, /compared with HEAD and HEAD\^/);
  assert.match(missing.stderr, /legacy budget increased for DESIGN\.md/);
});
