// The runner task over a profile's own sources: one that cannot be fetched or moved is named and stays, every other one moves, old
// plugin copies are retired whatever happened to the sources, a machine that does not answer is away, and a source whose checkout is
// gone from the Desktop keeps following its repository. Each fault here held a machine back for days on 2026-12-24.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { awayReason } from '../scripts/runner-roots.mjs';
import { RUNNER_SKILLS } from './fixtures/skill-discovery.mjs';
import { publishingWorld, skillAt, skillText } from './fixtures/skill-publishing.mjs';

const WINDOWS_ONLY = { skip: process.platform !== 'win32' && 'the runner task links Windows junctions through PowerShell', timeout: 1_800_000 };
const discover = { roots: ['{HOME}/Desktop'], owners: ['ExampleOrg'] };
const deployedText = (w, name, skill) => readFileSync(path.join(w.deployed(name), 'skills', skill, 'SKILL.md'), 'utf8');

test('a source edited in place and one that cannot be fetched stay and are named, and everything else is brought up to date', WINDOWS_ONLY, (t) => {
  const w = publishingWorld(t);
  const names = ['alpha', 'beta', 'gamma', 'omega'];
  const sources = Object.fromEntries(names.map((name) => [name, w.source(name, [name + '-skill'])]));
  w.gh(Object.fromEntries(names.map((name) => ['ExampleOrg/' + name, {}])));
  const board = path.join(w.desktop, 'ledger');
  mkdirSync(board);
  w.profile({ discover, alarms: '{HOME}/Desktop/ledger/.omo/alarms', runners: { root: w.runnerRoot, hosts: ['local'], plugins: [] } });
  const first = w.publish();
  assert.equal(first.status, 0, first.stdout + first.stderr);

  const old = skillAt(path.join(w.deployed('_plugins'), 'gone-kit-1.0.0', 'leftover'));
  symlinkSync(old, path.join(w.targets[0], 'leftover'), 'junction');
  const heads = Object.fromEntries(names.map((name) => [name, sources[name].land({ ['skills/' + name + '-skill/SKILL.md']: skillText(name + '-skill', 'second') })]));
  const edited = path.join(w.deployed('beta'), 'skills', 'beta-skill', 'SKILL.md');
  writeFileSync(edited, 'edited here');
  rmSync(sources.gamma.remote, { recursive: true });
  const second = w.publish();
  assert.equal(second.status, 1, second.stdout + second.stderr);
  assert.match(second.stdout, /local FAIL source beta was edited there and origin\/main lacks the edit, so it stays at [0-9a-f]{9}: skills\/beta-skill\/SKILL\.md/);
  assert.match(second.stdout, /FAIL fetch gamma (fatal|error): /, 'the line says why');
  assert.match(second.stdout, /end 2 failed$/m);
  for (const name of ['alpha', 'omega']) assert.equal(w.git(w.deployed(name), 'rev-parse', 'HEAD'), heads[name], name + ' stands behind the edited source and moves');
  assert.equal(readFileSync(edited, 'utf8'), 'edited here');
  for (const name of names) assert.ok(existsSync(path.join(w.targets[0], name + '-skill', 'SKILL.md')), name + ' still serves its skill');
  assert.ok(!existsSync(path.join(w.targets[0], 'leftover')), 'the old plugin copy is retired on a run with failures');
  const alarms = () => JSON.parse(readFileSync(path.join(board, '.omo', 'alarms', 'agenv-runner-skills.json'), 'utf8'));
  assert.deepEqual(alarms().open.map((a) => a.id).sort(), ['source-beta-local', 'source-gamma']);
  assert.match(alarms().open.find((a) => a.id === 'source-beta-local').summary, /beta-skill\/SKILL\.md/);

  // The edit lands on main, and the next run takes the source along without anyone touching the deployment.
  const landed = sources.beta.land({ 'skills/beta-skill/SKILL.md': 'edited here' });
  rmSync(sources.gamma.dir, { recursive: true });
  rmSync(w.deployed('gamma'), { recursive: true });
  const third = w.publish();
  assert.equal(third.status, 0, third.stdout + third.stderr);
  assert.equal(w.git(w.deployed('beta'), 'rev-parse', 'HEAD'), landed);
  assert.deepEqual(alarms().open, []);
  const fourth = w.publish();
  assert.equal(fourth.status, 0, fourth.stdout + fourth.stderr);
  assert.doesNotMatch(fourth.stdout, / updated|Retired|Moved|Removed|moved /, 'a run with nothing new changes nothing');
});

test('a deployed source follows its repository after its checkout is gone, and drops the skill the repository dropped', WINDOWS_ONLY, (t) => {
  const w = publishingWorld(t);
  const kept = w.source('kept', ['kept-skill']), dropped = w.source('dropped', ['dropped-skill']);
  w.gh({ 'ExampleOrg/kept': {}, 'ExampleOrg/dropped': {} });
  w.profile({ discover, runners: { root: w.runnerRoot, localRoot: w.runnerRoot, hosts: ['local'], plugins: [] } });
  assert.equal(w.publish().status, 0);
  assert.equal(w.pass(['--apply']).status, 0);
  assert.ok(w.resolved('kept-skill').every(Boolean) && w.resolved('dropped-skill').every(Boolean));

  rmSync(kept.dir, { recursive: true });
  const head = kept.land({ 'skills/kept-skill/SKILL.md': skillText('kept-skill', 'second') });
  // The checkout that stays pulls the commit that deleted its only skill, so it ships nothing to publish any more.
  dropped.land({ 'skills/dropped-skill': null, 'README.md': 'no skill here now\n' });
  w.git(dropped.dir, 'fetch', '-q', dropped.remote, 'main');
  w.git(dropped.dir, 'reset', '-q', '--hard', 'FETCH_HEAD');
  const run = w.publish();
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(w.git(w.deployed('kept'), 'rev-parse', 'HEAD'), head);
  assert.match(deployedText(w, 'kept', 'kept-skill'), /second/);
  assert.equal(w.resolved('dropped-skill')[0], null, run.stdout);
  const links = w.pass(['--apply']);
  assert.equal(links.status, 0, links.stdout + links.stderr);
  assert.deepEqual(w.resolved('dropped-skill'), [null, null]);
  assert.ok(w.resolved('kept-skill').every(Boolean));

  // One deployed before the task recorded origins says what is missing.
  w.git(path.join(w.runnerRoot, 'kept.git'), 'remote', 'remove', 'origin');
  const unknown = w.pass(['--apply']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stdout, /alert unpublished: kept is deployed at .*remote add origin <url>/);
});

test('two sources are held to ship one name by what they publish, whatever a checkout left behind still holds', WINDOWS_ONLY, (t) => {
  const w = publishingWorld(t);
  w.source('new-home', ['moved']);
  const left = w.source('old-home', ['moved', 'stayed']);
  w.gh({ 'ExampleOrg/new-home': {}, 'ExampleOrg/old-home': {} });
  w.profile({ discover, runners: { root: w.runnerRoot, hosts: ['local'], plugins: [] } });
  const both = w.publish();
  assert.match(both.stdout, /shipped by two sources: moved/);
  assert.equal(w.resolved('moved')[0], null);
  left.land({ 'skills/moved': null });
  const run = w.publish();
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.doesNotMatch(run.stdout, /shipped by two sources/);
  assert.equal(w.resolved('moved')[0], w.real(path.join(w.deployed('new-home'), 'skills', 'moved')));
});

test('a source skill a runner\'s own plugin ships is not linked there, and its earlier link goes', WINDOWS_ONLY, (t) => {
  const w = publishingWorld(t);
  w.source('box', ['look', 'plain']);
  w.gh({ 'ExampleOrg/box': {} });
  w.profile({ discover, runners: { root: w.runnerRoot, hosts: ['local'], plugins: [] } });
  assert.equal(w.publish().status, 0);
  assert.ok(w.resolved('look')[0]);
  w.plugin('codex', 'kit', '1.0.0', ['look']);
  const run = w.publish();
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /Retired link: .*look/);
  assert.equal(w.resolved('look')[0], null);
  assert.ok(w.resolved('plain')[0]);
});

test('a runner that does not answer is away: the run passes, the list names it and nothing reads as a fault', WINDOWS_ONLY, (t) => {
  const w = publishingWorld(t);
  w.source('box', ['look']);
  w.gh({ 'ExampleOrg/box': {} });
  const board = path.join(w.desktop, 'ledger');
  mkdirSync(board);
  // .invalid never resolves (RFC 2606), so no machine answers.
  const gone = 'agenv-no-runner.invalid';
  w.profile({ discover, alarms: '{HOME}/Desktop/ledger/.omo/alarms', runners: { root: { [gone]: 'C:/runner', local: w.runnerRoot }, hosts: [gone, 'local'], plugins: [] } });
  const run = w.publish();
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /agenv-no-runner\.invalid AWAY /);
  assert.match(run.stdout, /end every runner that answered passed; away: agenv-no-runner\.invalid$/m);
  assert.doesNotMatch(run.stdout, /FAIL/);
  assert.ok(w.resolved('look')[0], 'the machine that answered is served');
  const list = JSON.parse(readFileSync(path.join(board, '.omo', 'alarms', 'agenv-runner-skills.json'), 'utf8'));
  assert.deepEqual(list.open, []);
  assert.deepEqual(list.away.map((a) => a.host), [gone]);
  const log = path.join(w.root, 'runner-skills.log');
  writeFileSync(log, run.stdout);
  const read = spawnSync(process.execPath, [RUNNER_SKILLS, '--log-check', log, '--data-root', w.dataRoot], { encoding: 'utf8', windowsHide: true });
  assert.equal(read.status, 0, read.stdout);
  assert.match(read.stdout, /^1 runner linked every expected skill .*; away: agenv-no-runner\.invalid/);
});

test('only a machine that did not answer is away: one that refuses the key or shows another host key is a fault', () => {
  const said = (stderr, status = 255) => awayReason({ status, stderr });
  assert.match(said('ssh: connect to host lab-a port 22: Connection timed out\r\n'), /timed out/);
  assert.match(said('ssh: connect to host lab-a port 22: Connection refused'), /refused/);
  assert.match(said('ssh: Could not resolve hostname lab-a: Name or service not known'), /resolve/);
  assert.equal(said('runner@lab-a: Permission denied (publickey).'), null);
  assert.equal(said('@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.'), null);
  assert.equal(said('Connection timed out', 1), null, 'a command on the runner that failed is not ssh');
});
