// CASE-52, the link tasks' half: a skill an enabled plugin of a host ships is that host's from the plugin alone. On 2026-12-24 nine
// skills stood twice in Codex and one in Claude Code: links to plugin copies of ten days before, a source's skill of the same name,
// and a link the missing-skill repair had made into the other host's folder. Every name here is invented.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { LINKER } from './fixtures/skill-discovery.mjs';
import { publishingWorld, skillAt } from './fixtures/skill-publishing.mjs';

const discover = { roots: ['{HOME}/Desktop'], owners: ['ExampleOrg'] };
const link = (from, to) => { mkdirSync(path.dirname(to), { recursive: true }); symlinkSync(from, to, 'junction'); };
const text = (dir) => readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
const CHANGES = /^(Retired|Moved|Brought|Removed|Relinked|removing|Previous)/m;

test('CASE-52: a skill a host\'s enabled plugin ships is linked for the other host only, and the links already there are retired', (t) => {
  const w = publishingWorld(t);
  const [codex, claude] = w.targets;
  w.plugin('codex', 'kit', '2.0.0', ['look', 'read', 'hand', 'mine']);
  w.plugin('claude', 'pad', '1.0.0', ['draw']);
  const source = w.source('box', ['look', 'draw', 'plain']);
  w.gh({ 'ExampleOrg/box': {} });
  w.profile({ discover, runners: { localRoot: w.runnerRoot, hosts: [] } });
  // What earlier runs left: a source's own link, a plugin copy, and the repair's link into the other host's folder.
  link(path.join(source.dir, 'skills', 'look'), path.join(codex, 'look'));
  link(skillAt(path.join(w.deployed('_plugins'), 'kit-1.0.0', 'read'), 'old'), path.join(codex, 'read'));
  link(skillAt(path.join(claude, 'hand')), path.join(codex, 'hand'));
  // And what is not theirs: a real folder and a link to a folder of the person's own.
  const elsewhere = skillAt(path.join(w.home, 'own', 'mine'));
  link(elsewhere, path.join(codex, 'mine'));

  const preview = w.pass();
  assert.equal(preview.status, 1, preview.stdout + preview.stderr);
  assert.ok(lstatSync(path.join(codex, 'look')).isSymbolicLink(), 'a preview takes nothing away');
  const applied = w.pass(['--apply']);
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  for (const name of ['look', 'read', 'hand']) assert.ok(!existsSync(path.join(codex, name)), name + ' is the plugin\'s in Codex: ' + applied.stdout);
  assert.match(applied.stdout, /Retired link: .*look -> .*box.*an enabled plugin of this host ships look/);
  assert.deepEqual(w.resolved('look'), [null, w.real(path.join(source.dir, 'skills', 'look'))]);
  assert.deepEqual(w.resolved('draw'), [w.real(path.join(source.dir, 'skills', 'draw')), null]);
  assert.deepEqual(w.resolved('plain'), w.targets.map(() => w.real(path.join(source.dir, 'skills', 'plain'))));
  assert.ok(existsSync(path.join(claude, 'hand', 'SKILL.md')) && existsSync(path.join(source.dir, 'skills', 'look', 'SKILL.md')), 'only links went');
  assert.equal(w.resolved('mine')[0], w.real(elsewhere));
  assert.ok(w.status().kept.some((line) => line.includes('mine') && line.includes('did not make')), 'what stays doubled is named');
  const again = w.pass(['--apply']);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.doesNotMatch(again.stdout, CHANGES, 'a second run changes nothing');
});

test('CASE-52: a skill one host borrows from another host\'s plugin follows the version installed there, and the copy it left goes', (t) => {
  const w = publishingWorld(t);
  const [codex, claude] = w.targets, copies = w.deployed('_plugins');
  w.plugin('codex', 'kit', '2.0.0', ['look', 'read']);
  for (const name of ['look', 'read']) link(skillAt(path.join(copies, 'kit-1.0.0', name), 'old'), path.join(claude, name));
  link(skillAt(path.join(copies, 'lost-1.0.0', 'orphan')), path.join(claude, 'orphan'));
  const past = new Date(Date.now() - 2 * 3_600_000);
  utimesSync(path.join(copies, 'kit-1.0.0'), past, past);
  // A source of the same name does not take the entry from a plugin that is installed.
  w.source('box', ['look']);
  w.gh({ 'ExampleOrg/box': {} });
  w.profile({ discover, runners: { localRoot: w.runnerRoot, hosts: [] } });

  const first = w.pass(['--apply']);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  for (const name of ['look', 'read']) {
    assert.equal(w.resolved(name)[1], w.real(path.join(copies, 'kit-2.0.0', name)));
    assert.match(text(path.join(claude, name)), /from kit 2\.0\.0/);
    assert.ok(!existsSync(path.join(codex, name)), 'Codex has the plugin itself');
  }
  assert.match(first.stdout, /removing the plugin copy no skill folder links: .*kit-1\.0\.0/);
  assert.deepEqual(readdirSync(copies).sort(), ['kit-2.0.0', 'lost-1.0.0']);
  assert.ok(existsSync(path.join(claude, 'orphan', 'SKILL.md')), 'a copy whose plugin nobody has any more still works');
  assert.ok(w.status().kept.some((line) => /orphan stays on lost-1\.0\.0: no host here has that plugin enabled/.test(line)));
  const again = w.pass(['--apply']);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.doesNotMatch(again.stdout, CHANGES);

  // The same version installed again with other bytes, as a plugin that follows its branch is.
  writeFileSync(path.join(w.home, '.codex/plugins/cache/mkt/kit/2.0.0/skills/look/SKILL.md'), 'reinstalled');
  assert.equal(w.pass(['--apply']).status, 0);
  assert.equal(text(path.join(claude, 'look')), 'reinstalled');
  // A copy made within the hour may belong to a task that is about to link it.
  w.plugin('codex', 'kit', '3.0.0', ['look', 'read']);
  assert.equal(w.pass(['--apply']).status, 0);
  assert.match(text(path.join(claude, 'read')), /from kit 3\.0\.0/);
  assert.ok(existsSync(path.join(copies, 'kit-2.0.0')));
});

test('CASE-52: while a host\'s plugin list cannot be read nothing of it is retired, nothing doubtful is linked and the pass says so', (t) => {
  const w = publishingWorld(t);
  const [codex, claude] = w.targets;
  w.plugin('codex', 'kit', '2.0.0', ['look', 'read']);
  const source = w.source('box', ['look', 'plain']);
  link(skillAt(path.join(w.deployed('_plugins'), 'kit-1.0.0', 'read'), 'old'), path.join(codex, 'read'));
  w.gh({ 'ExampleOrg/box': {} });
  w.profile({ discover, runners: { localRoot: w.runnerRoot, hosts: [] } });
  w.breakCodex();
  const r = w.pass(['--apply']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /alert plugins: the codex plugin list could not be read/);
  assert.ok(existsSync(path.join(codex, 'read', 'SKILL.md')) && !existsSync(path.join(codex, 'look')));
  assert.equal(w.resolved('plain')[0], w.real(path.join(source.dir, 'skills', 'plain')));
  assert.equal(w.resolved('look')[1], w.real(path.join(source.dir, 'skills', 'look')), 'Claude Code\'s list was read');
  assert.ok(claude);
});

test('CASE-52: linking one named source leaves out what a plugin ships, as agenv load links them', (t) => {
  const w = publishingWorld(t);
  w.plugin('codex', 'kit', '2.0.0', ['look']);
  const source = w.source('box', ['look', 'plain']);
  const run = (...args) => spawnSync(process.execPath, [LINKER, '--source', path.join(source.dir, 'skills'), '--link-mode', 'junction', ...args], { encoding: 'utf8', windowsHide: true, env: w.env });
  const applied = run('--apply');
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  assert.deepEqual(w.resolved('look'), [null, w.real(path.join(source.dir, 'skills', 'look'))]);
  assert.ok(w.resolved('plain').every(Boolean));
  assert.match(run().stdout, /0 repairs/);
});

test('a link one checkout of a repository served moves to the checkout that serves it now, and a stranger\'s link stays', (t) => {
  const w = publishingWorld(t);
  const source = w.source('box', ['look', 'plain']);
  w.gh({ 'ExampleOrg/box': {} });
  w.profile({ discover, runners: { localRoot: w.runnerRoot, hosts: [] } });
  assert.equal(w.pass(['--apply']).status, 0);
  assert.equal(w.resolved('look')[0], w.real(path.join(source.dir, 'skills', 'look')));
  // The runner task deploys the source on this machine, which then serves it.
  const bare = path.join(w.runnerRoot, 'box.git');
  w.git(w.root, 'clone', '-q', '--bare', source.dir, bare);
  w.git(bare, 'worktree', 'add', '-q', '--detach', w.deployed('box'), 'HEAD');
  const own = skillAt(path.join(w.home, 'own', 'plain'));
  renameSync(path.join(w.targets[1], 'plain'), path.join(w.root, 'old-link'));
  link(own, path.join(w.targets[1], 'plain'));
  const moved = w.pass(['--apply']);
  assert.match(moved.stdout, /Moved link from .*Desktop/);
  assert.deepEqual(w.resolved('look'), w.targets.map(() => w.real(path.join(w.deployed('box'), 'skills', 'look'))));
  assert.equal(w.resolved('plain')[1], w.real(own));
  assert.equal(moved.status, 1, 'a link nobody here made is a conflict a person settles');
  assert.equal(w.status().alerts.length, 1);
});

test('a fault of the pass reaches the folder a board reads, is asked of a person on its second hour and clears', (t) => {
  const w = publishingWorld(t);
  w.source('box', ['look']);
  w.gh({});
  const board = path.join(w.desktop, 'ledger', '.omo', 'alarms');
  mkdirSync(path.join(w.desktop, 'ledger'));
  w.profile({ discover, alarms: '{HOME}/Desktop/ledger/.omo/alarms' });
  const list = (name = 'agenv-skill-links') => JSON.parse(readFileSync(path.join(board, name + '.json'), 'utf8'));
  writeFileSync(path.join(w.root, 'state-placeholder'), '');
  mkdirSync(path.dirname(w.statusFile), { recursive: true });
  writeFileSync(path.join(path.dirname(w.statusFile), 'omo-shims.log'), 'Shim changed during audit: ulw\n');
  assert.equal(w.pass(['--apply']).status, 1);
  const [first] = list().open;
  assert.deepEqual([first.id, first.passes, first.ledger], ['github-ExampleOrg-box', 1, false]);
  assert.match(first.summary, /GitHub could not be read/);
  assert.match(list('agenv-omo-shims').open[0].summary, /Shim changed during audit/);
  assert.equal(w.pass(['--apply']).status, 1);
  const [second] = list().open;
  assert.deepEqual([second.id, second.passes, second.ledger, second.since], [first.id, 2, true, first.since]);
  w.pass();
  assert.equal(list().open[0].passes, 2, 'a preview by hand is no run of the task');
  w.gh({ 'ExampleOrg/box': {} });
  writeFileSync(path.join(path.dirname(w.statusFile), 'omo-shims.log'), 'OmoShims Apply: 0 shim(s) needing repair\n');
  assert.equal(w.pass(['--apply']).status, 0);
  assert.deepEqual([list().open, list('agenv-omo-shims').open], [[], []]);
  assert.equal(list().every, 60);
  w.profile({ discover, alarms: '{HOME}/Desktop/gone/.omo/alarms' });
  const lost = w.pass(['--apply']);
  assert.equal(lost.status, 1);
  assert.match(lost.stdout, /skillLinks\.alarms names .*is not here/);
  assert.ok(!existsSync(path.join(w.desktop, 'gone')), 'a removed checkout is not brought back as an empty folder');
});
