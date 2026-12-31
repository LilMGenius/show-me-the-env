// The profile's keepRunning list: each program with a start command becomes the hidden agenv-<id>
// current-user logon task with the CPA task's 999/PT1M restart and battery settings; a registration
// that already matches is left alone; a task this list registered whose entry left the profile is
// unregistered and no other task is touched; save captures only tasks this list registered; and the
// check fails while an entry is missing or does not answer. Task Scheduler and the programs are an
// in-memory host whose register reads the very XML agenv hands schtasks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkKeepRunning } from '../src/list-keep-running.mjs';
import { listAdapter, planLists, readLists } from '../src/profiles/lists.mjs';
import { commandLine, desiredTask, launcherPath, MARK, POLICY, readEntry, realHost, seconds, splitCommandLine, taskXml } from '../src/platform/keep-running.mjs';
import { run } from '../src/runtime.mjs';
import { commitSave, preview } from '../src/profiles/save.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const WINDOWS_HOME = ['C:', 'Users', 'example'].join('\\');
const POSIX_HOME = ['', 'home', 'example'].join('/');
const HOME = WINDOWS_HOME;
const NODE = 'C:\\Program Files\\nodejs\\node.exe';
const LAUNCHER = WINDOWS_HOME + '\\.local\\share\\show-me-the-env\\keep-running.vbs';

const tag = (xml, name) => xml.match(new RegExp('<' + name + '>([^<]*)</' + name + '>'))?.[1];
const unxml = (s) => s?.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function host({ tasks = [], answers = {}, programs = { node: NODE } } = {}) {
  const calls = [];
  const launcher = { path: LAUNCHER, current: false };
  const h = {
    calls,
    launcherState: launcher,
    user: 'EXAMPLE\\someone',
    launcher: () => ({ ...launcher }),
    installLauncher() { calls.push(['installLauncher']); launcher.current = true; return { ok: true }; },
    tasks: async () => tasks.map((t) => ({ ...t })),
    resolve: async (c) => (/^[A-Za-z]:\\/.test(c) ? c : programs[c] ?? null),
    async register(name, bytes) {
      calls.push(['register', name]);
      assert.deepEqual([...bytes.subarray(0, 2)], [0xff, 0xfe], 'schtasks reads UTF-16 with its byte order mark');
      const xml = bytes.subarray(2).toString('utf16le');
      const task = {
        name, description: unxml(tag(xml, 'Description')), actions: (xml.match(/<Exec>/g) ?? []).length, execute: unxml(tag(xml, 'Command')), arguments: unxml(tag(xml, 'Arguments')),
        hidden: tag(xml, 'Hidden') === 'true', logon: /<LogonTrigger>/.test(xml), restartCount: Number(tag(xml, 'Count')), restartInterval: tag(xml, 'Interval'),
        runOnBattery: tag(xml, 'DisallowStartIfOnBatteries') === 'false', stopOnBattery: tag(xml, 'StopIfGoingOnBatteries') === 'true', executionTimeLimit: tag(xml, 'ExecutionTimeLimit'), state: 'Ready', xml,
      };
      const at = tasks.findIndex((t) => t.name === name);
      if (at >= 0) tasks[at] = task; else tasks.push(task);
      return { ok: true };
    },
    async start(name) { calls.push(['start', name]); const t = tasks.find((x) => x.name === name); if (t) { t.state = 'Running'; const id = name.replace(/^agenv-/, ''); if (id in answers) answers[id] = true; } return { ok: true }; },
    async stop(name) { calls.push(['stop', name]); return { ok: true }; },
    async unregister(name) { calls.push(['unregister', name]); const at = tasks.findIndex((t) => t.name === name); if (at >= 0) tasks.splice(at, 1); return { ok: true }; },
    async health(argv) { calls.push(['health', argv.join(' ')]); const id = Object.keys(answers).find((k) => argv.join(' ').includes(k)); return { ok: Boolean(answers[id]), reason: answers[id] ? null : 'exited 1' }; },
  };
  return { h, tasks, answers };
}

const ctxOf = (h, platform = 'win32', env = { SystemRoot: 'C:\\Windows' }) => ({ platform, home: HOME, env, keepRunningHost: h, keepRunningPollMs: 1, keepRunningWaitMs: 5 });
const sample = { id: 'sample', start: ['node', '{HOME}/tools/sample server.mjs', '--port', '7'], health: ['node', '{HOME}/tools/sample server.mjs', 'ping'] };

async function loadAll(profile, ctx) {
  const plan = await planLists({ profile, ctx });
  const adapter = listAdapter({ profile, ctx });
  const results = [];
  for (const a of plan.desired) results.push(a.block ? { id: a.id, blocked: a.block } : { id: a.id, ...(await adapter.apply({ ...a, resourceKeys: a.writes })) });
  return { plan, results };
}

test('the task XML is a hidden current-user logon task with the CPA restart and battery policy', () => {
  assert.deepEqual(POLICY, { restartCount: 999, restartInterval: 'PT1M', runOnBattery: true, executionTimeLimit: 'PT0S' });
  const e = readEntry(sample, { home: HOME, platform: 'win32' });
  assert.equal(launcherPath(HOME), LAUNCHER);
  const want = desiredTask(e, NODE, launcherPath(HOME), 'C:\\Windows\\System32\\wscript.exe');
  assert.equal(want.name, 'agenv-sample');
  assert.equal(want.arguments, '//B //NoLogo ' + LAUNCHER + ' 999 60 "C:\\Program Files\\nodejs\\node.exe" "' + WINDOWS_HOME + '\\tools\\sample server.mjs" --port 7');
  assert.deepEqual([seconds('PT1M'), seconds('PT1H30S'), seconds('PT45S')], [60, 3630, 45]);
  assert.throws(() => seconds('P1D'), /not a PT duration/);
  const xml = taskXml(want, 'EXAMPLE\\someone').text;
  assert.match(xml, /<LogonTrigger><Enabled>true<\/Enabled><UserId>EXAMPLE\\someone<\/UserId><\/LogonTrigger>/);
  assert.match(xml, /<RunLevel>LeastPrivilege<\/RunLevel>/);
  assert.match(xml, /<RestartOnFailure><Interval>PT1M<\/Interval><Count>999<\/Count><\/RestartOnFailure>/);
  assert.match(xml, /<DisallowStartIfOnBatteries>false<\/DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false<\/StopIfGoingOnBatteries>/);
  assert.match(xml, /<ExecutionTimeLimit>PT0S<\/ExecutionTimeLimit><Hidden>true<\/Hidden>/);
  assert.match(xml, /<Command>C:\\Windows\\System32\\wscript\.exe<\/Command>/);
  assert.match(xml, new RegExp('<Description>' + MARK + 'sample</Description>'));
});

test('arguments survive the Windows command-line rules both ways', () => {
  for (const argv of [['a'], ['C:\\Program Files\\x.exe', 'two words', ''], ['say "hi"', 'trail\\', 'C:\\dir with space\\'], ['x\\\\"y']]) {
    assert.deepEqual(splitCommandLine(commandLine(argv)), argv);
  }
});

test('an entry names its program by a bare name, an absolute path or a {HOME} path', () => {
  assert.equal(readEntry({ id: 'x', start: ['./run.sh'] }, { home: HOME, platform: 'win32' }).error, 'x: start names its program by a bare name, an absolute path or a {HOME} path, not ./run.sh');
  assert.match(readEntry({ id: 'x', start: ['node'], ownedBy: 'service X' }, { home: HOME, platform: 'win32' }).error, /no start command/);
  assert.match(readEntry({ id: 'x' }, { home: HOME, platform: 'win32' }).error, /names its start command/);
  assert.match(readEntry({ id: 'X Y', start: ['node'] }, { home: HOME, platform: 'win32' }).error, /plain lowercase/);
  assert.match(readEntry({ id: 'x', start: ['node'], replaces: ['agenv-cli-proxy-api'] }, { home: HOME, platform: 'win32' }).error, /did not register/);
  assert.deepEqual(readEntry(sample, { home: POSIX_HOME, platform: 'linux' }).start, ['node', POSIX_HOME + '/tools/sample server.mjs', '--port', '7']);
});

test('load registers a missing entry, starts it until it answers, then removes the task it replaces', async () => {
  const { h, tasks } = host({ tasks: [{ name: 'sample-autostart', description: '', actions: 1 }], answers: { sample: false } });
  const profile = { keepRunning: [{ ...sample, replaces: ['sample-autostart'] }] };
  const { results } = await loadAll(profile, ctxOf(h));
  assert.deepEqual(results.map((r) => [r.id, r.status]), [['list:keepRunning:sample', 'changed']]);
  assert.deepEqual(h.calls.filter((c) => c[0] !== 'health'), [['installLauncher'], ['register', 'agenv-sample'], ['start', 'agenv-sample'], ['unregister', 'sample-autostart']]);
  assert.deepEqual(tasks.map((t) => t.name), ['agenv-sample']);
  const again = await planLists({ profile, ctx: ctxOf(h) });
  assert.deepEqual(again.desired, []);
  assert.deepEqual(again.report, [{ key: 'keepRunning', declared: 1, present: 1, missing: 0 }]);
});

test('a replaced task stays while the new task does not answer', async () => {
  const { h, tasks } = host({ tasks: [{ name: 'sample-autostart', description: '', actions: 1 }], answers: {} });
  const { results } = await loadAll({ keepRunning: [{ ...sample, replaces: ['sample-autostart'] }] }, ctxOf(h));
  assert.equal(results[0].status, 'failed');
  assert.match(results[0].summary, /does not answer/);
  assert.ok(tasks.some((t) => t.name === 'sample-autostart'));
});

test('a registration that matches is not written again, and a changed start re-registers it', async () => {
  const { h, tasks } = host({ answers: { sample: true } });
  await loadAll({ keepRunning: [sample] }, ctxOf(h));
  const first = h.calls.filter((c) => c[0] === 'register').length;
  assert.equal(first, 1);
  const quiet = await loadAll({ keepRunning: [sample] }, ctxOf(h));
  assert.deepEqual(quiet.plan.desired, []);
  assert.equal(h.calls.filter((c) => c[0] === 'register').length, 1);
  tasks[0].restartCount = 3;
  const drifted = await loadAll({ keepRunning: [sample] }, ctxOf(h));
  assert.equal(drifted.results[0].status, 'changed');
  const changed = { ...sample, start: ['node', '{HOME}/tools/sample server.mjs', '--port', '8'] };
  await loadAll({ keepRunning: [changed] }, ctxOf(h));
  assert.equal(h.calls.filter((c) => c[0] === 'register').length, 3);
  assert.match(tasks.find((t) => t.name === 'agenv-sample').arguments, /--port 8$/);
});

test('a launcher copy that differs from the product is installed again without registering the task again', async () => {
  const { h } = host({ answers: { sample: true } });
  await loadAll({ keepRunning: [sample] }, ctxOf(h));
  h.launcherState.current = false;
  const { results } = await loadAll({ keepRunning: [sample] }, ctxOf(h));
  assert.equal(results[0].status, 'changed');
  assert.deepEqual(h.calls.filter((c) => c[0] === 'installLauncher' || c[0] === 'register'), [['installLauncher'], ['register', 'agenv-sample'], ['installLauncher']]);
  assert.match(readEntry({ id: 'x', start: ['node', 'say "hi"'] }, { home: HOME, platform: 'win32' }).error, /double quote/);
});

test('an entry removed from the profile unregisters its task, and no other task is touched', async () => {
  const { h, tasks } = host({ answers: { sample: true } });
  await loadAll({ keepRunning: [sample, { id: 'old', start: ['node', '{HOME}/old.mjs'] }] }, ctxOf(h));
  tasks.push({ name: 'agenv-cli-proxy-api', description: 'agenv-cli-proxy-api', actions: 1 }, { name: 'bsk-daemon-0a1b', description: '', actions: 1 }, { name: 'agenv-forged', description: MARK + 'other', actions: 1 });
  const { results } = await loadAll({ keepRunning: [sample] }, ctxOf(h));
  assert.deepEqual(results.map((r) => [r.id, r.status]), [['list:keepRunning:remove agenv-old', 'changed']]);
  assert.deepEqual(h.calls.filter((c) => c[0] === 'stop' || c[0] === 'unregister'), [['stop', 'agenv-old'], ['unregister', 'agenv-old']]);
  assert.deepEqual(tasks.map((t) => t.name).sort(), ['agenv-cli-proxy-api', 'agenv-forged', 'agenv-sample', 'bsk-daemon-0a1b']);
  // An empty list removes every task the list registered.
  await loadAll({ keepRunning: [] }, ctxOf(h));
  assert.deepEqual(tasks.map((t) => t.name).sort(), ['agenv-cli-proxy-api', 'agenv-forged', 'bsk-daemon-0a1b']);
});

test('an entry whose checkout cannot be found keeps its registered task, and an entry that left still loses its own', async () => {
  const { h, tasks } = host({ answers: { sample: true } });
  await loadAll({ keepRunning: [sample, { id: 'old', start: ['node', '{HOME}/old.mjs'] }] }, ctxOf(h));
  const moved = { keepRunning: [{ ...sample, start: ['node', '{CHECKOUT:moved}/server.mjs'] }] };
  const { plan, results } = await loadAll(moved, ctxOf(h));
  assert.deepEqual(plan.desired.map((d) => [d.inputs.item, d.block?.code]), [['sample', 'entry-invalid'], ['remove agenv-old', undefined]]);
  assert.deepEqual(results.map((r) => r.status ?? r.blocked.status), ['failed', 'changed']);
  assert.deepEqual(tasks.map((t) => t.name), ['agenv-sample']);
  assert.deepEqual((await checkKeepRunning({ profile: moved, ctx: ctxOf(h) })).map((r) => [r.id, r.ok]), [['sample', false]]);
});

test('an entry that switches to its own service has its agenv task ended and unregistered', async () => {
  const { h, tasks } = host({ answers: { sample: true } });
  await loadAll({ keepRunning: [sample] }, ctxOf(h));
  assert.deepEqual(tasks.map((t) => t.name), ['agenv-sample']);
  const owned = { keepRunning: [{ id: 'sample', ownedBy: 'the program service', health: sample.health }] };
  const { results } = await loadAll(owned, ctxOf(h));
  assert.deepEqual(results.map((r) => [r.id, r.status]), [['list:keepRunning:remove agenv-sample', 'changed']]);
  assert.deepEqual(tasks, []);
  assert.deepEqual((await planLists({ profile: owned, ctx: ctxOf(h) })).desired, []);
});

test('a program its own service keeps running is only checked, never registered', async () => {
  const { h, tasks, answers } = host({ answers: { tailscale: true } });
  const profile = { keepRunning: [{ id: 'tailscale', ownedBy: 'Windows service Tailscale', health: ['tailscale', 'status', '--self=true', '--peers=false'] }] };
  assert.deepEqual((await loadAll(profile, ctxOf(h))).plan.desired, []);
  answers.tailscale = false;
  const { plan } = await loadAll(profile, ctxOf(h));
  assert.equal(plan.desired[0].block.status, 'failed');
  assert.match(plan.desired[0].block.reason, /Windows service Tailscale keeps it running/);
  assert.deepEqual(tasks, []);
  assert.ok(!h.calls.some((c) => c[0] === 'register' || c[0] === 'start'));
});

test('on macOS and Linux an entry agenv would register is unsupported with its reason', async () => {
  const { h } = host();
  const { plan } = await loadAll({ keepRunning: [sample] }, ctxOf(h, 'linux'));
  assert.equal(plan.desired[0].block.status, 'unsupported');
  assert.match(plan.desired[0].block.reason, /logon task on Windows only; on linux keep it running with your own systemd user unit/);
  assert.deepEqual(h.calls, []);
});

test('save captures only tasks this list registered, as {HOME} paths, and a second save is quiet', async (t) => {
  const { h, tasks } = host({ answers: { sample: true } });
  await loadAll({ keepRunning: [sample, { id: 'extra', start: ['node', '{HOME}/extra.mjs', '--flag'] }] }, ctxOf(h));
  tasks.push({ name: 'bsk-daemon-0a1b', description: 'bsk daemon', actions: 1, arguments: '--headless x' }, { name: 'agenv-quota-guard', description: '', actions: 1, arguments: '--headless y' });
  const dataRoot = mkdtempSync(path.join(os.tmpdir(), 'agenv-keep-save-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  const declared = { keepRunning: [sample] };
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify(declared, null, 2) + '\n');
  const before = h.calls.length;
  const lists = await readLists({ profile: declared, ctx: ctxOf(h), file: () => null });
  assert.deepEqual(lists.values.keepRunning, [sample, { id: 'extra', start: [NODE, '{HOME}/extra.mjs', '--flag'] }]);
  assert.deepEqual(h.calls.slice(before), [], 'save starts no program to read the list');
  const p = preview({ dataRoot, entries: [], lists: lists.values, conflicts: [], refused: [], failures: [], authRequirements: [] });
  assert.deepEqual(p.preview.listChanges.map((c) => [c.key, c.removed.length, c.added.map((a) => a.id)]), [['keepRunning', 0, ['extra']]]);
  commitSave(p, { approval: p.preview.digest });
  const saved = JSON.parse(readFileSync(path.join(dataRoot, 'manifest.json'), 'utf8'));
  const again = await readLists({ profile: saved, ctx: ctxOf(h), file: () => null });
  assert.equal(preview({ dataRoot, entries: [], lists: again.values, conflicts: [], refused: [], failures: [], authRequirements: [] }).status, 'satisfied');
});

test('the verify script fails on an owned program that does not answer and on an unregistered entry', (t) => {
  const dataRoot = mkdtempSync(path.join(os.tmpdir(), 'agenv-keep-verify-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  const script = path.join(import.meta.dirname, '..', 'scripts', 'keep-running-check.mjs');
  const check = (keepRunning) => {
    writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify({ keepRunning }));
    return spawnSync(process.execPath, [script, '--data-root', dataRoot], { encoding: 'utf8', windowsHide: true });
  };
  const answers = check([{ id: 'owned-ok', ownedBy: 'a test', health: [process.execPath, '-e', 'process.exit(0)'] }]);
  // A task this list registered on the machine for another profile is an orphan here, so it alone may fail the run.
  assert.equal(answers.status, /^FAIL agenv-/m.test(answers.stdout) ? 1 : 0, answers.stdout + answers.stderr);
  assert.match(answers.stdout, /^PASS owned-ok$/m);
  const silent = check([{ id: 'owned-down', ownedBy: 'a test', health: [process.execPath, '-e', 'process.exit(3)'] }]);
  assert.equal(silent.status, 1);
  assert.match(silent.stdout, /^FAIL owned-down: owned-down does not answer .*a test keeps it running/m);
  const unregistered = check([{ id: 'never-registered-' + process.pid, start: [process.execPath, '-e', '0'] }]);
  if (process.platform === 'win32') {
    assert.equal(unregistered.status, 1, unregistered.stdout + unregistered.stderr);
    assert.match(unregistered.stdout, /^FAIL never-registered-\d+: agenv-never-registered-\d+: not registered$/m);
  } else {
    assert.equal(unregistered.status, 0);
    assert.match(unregistered.stdout, /^SKIP never-registered-\d+: keepRunning registers/m);
  }
});

test('the check fails while an entry is unregistered, does not answer, or a removed entry keeps its task', async () => {
  const { h, tasks, answers } = host({ answers: { sample: true, tailscale: true } });
  const profile = { keepRunning: [sample, { id: 'tailscale', ownedBy: 'Windows service Tailscale', health: ['tailscale', 'status'] }] };
  const rows = async () => (await checkKeepRunning({ profile, ctx: ctxOf(h) })).map((r) => [r.id, r.ok]);
  assert.deepEqual(await rows(), [['sample', false], ['tailscale', true]]);
  await loadAll(profile, ctxOf(h));
  assert.deepEqual(await rows(), [['sample', true], ['tailscale', true]]);
  answers.sample = false;
  answers.tailscale = false;
  assert.deepEqual(await rows(), [['sample', false], ['tailscale', false]]);
  answers.sample = true;
  answers.tailscale = true;
  tasks.push({ name: 'agenv-gone', description: MARK + 'gone', actions: 1 });
  assert.deepEqual(await rows(), [['sample', true], ['tailscale', true], ['agenv-gone', false]]);
});

// The ima2, bsk and Tailscale profile (LJ-P1-28): ima2 is the one program agenv registers; bsk and
// Tailscale already have their own task or service, so agenv only checks them, never registers them.
const IMA2 = { id: 'ima2', start: ['node', '{HOME}/ima2/server.mjs'], health: ['node', '{HOME}/ima2/server.mjs', 'ping'] };
const BSK = { id: 'bsk', ownedBy: 'task agenv-bsk-daemon', health: ['node', 'bsk-doctor'] };
const TS = { id: 'tailscale', ownedBy: 'Windows service Tailscale', health: ['node', 'tailscale-status'] };
const ima2Profile = { keepRunning: [IMA2, BSK, TS] };

test('ima2 is registered once as the agenv logon task; bsk and Tailscale get no task and a second load writes nothing', async () => {
  const { h, tasks } = host({ answers: { 'server.mjs': true, 'bsk-doctor': true, 'tailscale-status': true } });
  const first = await loadAll(ima2Profile, ctxOf(h));
  assert.deepEqual(first.results.map((r) => [r.id, r.status]), [['list:keepRunning:ima2', 'changed']]);
  assert.deepEqual(tasks.map((t) => t.name), ['agenv-ima2']);
  assert.equal(tasks[0].description, MARK + 'ima2');
  const before = h.calls.filter((c) => c[0] === 'register').length;
  const again = await loadAll(ima2Profile, ctxOf(h));
  assert.deepEqual(again.plan.desired, []);
  assert.equal(h.calls.filter((c) => c[0] === 'register').length, before, 'a matching registration is not written again');
  assert.deepEqual(tasks.map((t) => t.name), ['agenv-ima2'], 'no agenv-bsk or agenv-tailscale task exists');
});

test('the check names ima2, bsk and Tailscale separately and fails the one that is down', async () => {
  const { h, answers } = host({ answers: { 'server.mjs': true, 'bsk-doctor': true, 'tailscale-status': true } });
  await loadAll(ima2Profile, ctxOf(h));
  const rows = async () => (await checkKeepRunning({ profile: ima2Profile, ctx: ctxOf(h) })).map((r) => [r.id, r.ok]);
  assert.deepEqual(await rows(), [['ima2', true], ['bsk', true], ['tailscale', true]]);
  answers['bsk-doctor'] = false;
  assert.deepEqual(await rows(), [['ima2', true], ['bsk', false], ['tailscale', true]]);
  answers['bsk-doctor'] = true;
  answers['tailscale-status'] = false;
  answers['server.mjs'] = false;
  assert.deepEqual(await rows(), [['ima2', false], ['bsk', true], ['tailscale', false]]);
});

test('an entry cannot take a task name the product registers itself', async () => {
  const { h, tasks } = host();
  for (const id of ['bsk-daemon', 'cli-proxy-api', 'quota-guard', 'hook-watch', 'skill-links']) {
    const e = readEntry({ id, start: ['node', '{HOME}/x.mjs'] }, { home: HOME, platform: 'win32' });
    assert.match(e.error, new RegExp('agenv-' + id + ' is a task the product registers itself'), id);
  }
  // The same name as an owner-checked entry registers nothing, so it stays allowed.
  assert.equal(readEntry({ id: 'bsk-daemon', ownedBy: 'the BrowserSkill task', health: ['node', 'x'] }, { home: HOME, platform: 'win32' }).error, undefined);
  const { plan } = await loadAll({ keepRunning: [{ id: 'bsk-daemon', start: ['node', '{HOME}/x.mjs'] }] }, ctxOf(h));
  assert.equal(plan.desired[0].block.code, 'entry-invalid');
  assert.deepEqual(tasks, []);
  assert.ok(!h.calls.some((c) => c[0] === 'register'));
});

test('a task that matches but is switched off is registered again and started', async () => {
  const { h, tasks } = host({ answers: { sample: true } });
  await loadAll({ keepRunning: [sample] }, ctxOf(h));
  tasks[0].state = 'Disabled';
  const { plan, results } = await loadAll({ keepRunning: [sample] }, ctxOf(h));
  assert.deepEqual(plan.report, [{ key: 'keepRunning', declared: 1, present: 0, missing: 1 }]);
  assert.equal(results[0].status, 'changed');
  assert.notEqual(tasks[0].state, 'Disabled');
});

const quiet = { id: 'quiet', start: ['node', '{HOME}/quiet.mjs'] };

test('without a health command a task that never ran or ended with an error is not running', async () => {
  const { h, tasks } = host();
  const profile = { keepRunning: [quiet] };
  await loadAll(profile, ctxOf(h));
  const row = async () => (await checkKeepRunning({ profile, ctx: ctxOf(h) }))[0];
  assert.match((await row()).note, /names no health command/);
  Object.assign(tasks[0], { state: 'Ready', lastResult: 267011 });
  assert.match((await row()).why, /never run/);
  Object.assign(tasks[0], { lastResult: 1 });
  assert.match((await row()).why, /ended with 1/);
  const { results } = await loadAll(profile, ctxOf(h));
  assert.equal(results[0].status, 'changed');
  assert.equal(tasks[0].state, 'Running');
  // The launcher treats exit 0 as done, so load does not start the program again and the check says so.
  Object.assign(tasks[0], { state: 'Ready', lastResult: 0 });
  assert.deepEqual((await planLists({ profile, ctx: ctxOf(h) })).desired, []);
  assert.match((await row()).note, /ended by itself/);
});

test('a task another account registered under the same name is reported and left alone', async () => {
  const { h, tasks } = host();
  const profile = { keepRunning: [quiet] };
  await loadAll(profile, ctxOf(h));
  tasks[0].otherAccount = true;
  const { plan } = await loadAll(profile, ctxOf(h));
  assert.match(plan.desired[0].block.reason, /another account/);
  assert.deepEqual((await planLists({ profile: { keepRunning: [] }, ctx: ctxOf(h) })).desired, [], 'it is not removed either');
  assert.equal(h.calls.filter((c) => c[0] === 'register').length, 1);
});

test('the task starts the script host of the Windows folder this machine has', async () => {
  const { h, tasks } = host();
  await loadAll({ keepRunning: [quiet] }, ctxOf(h, 'win32', { SystemRoot: 'E:\\Windows' }));
  assert.equal(tasks[0].execute, 'E:\\Windows\\System32\\wscript.exe');
  const { plan } = await loadAll({ keepRunning: [quiet] }, ctxOf(h, 'win32', {}));
  assert.match(plan.desired[0].block.reason, /SystemRoot/);
});

// The host's own script under Windows PowerShell, with only the ScheduledTasks functions replaced.
const scheduled = (fakes) => realHost({ platform: 'win32', env: process.env }, { run: (o) => {
  const at = o.args.indexOf('-EncodedCommand') + 1;
  const script = fakes + '\n' + Buffer.from(o.args[at], 'base64').toString('utf16le');
  return run({ ...o, args: [...o.args.slice(0, at), Buffer.from(script, 'utf16le').toString('base64')] });
} });

test('a scheduler that refuses the read is a failure, never an empty task list', { skip: process.platform !== 'win32' }, async () => {
  const refused = scheduled("function Get-ScheduledTask { [CmdletBinding()]param($TaskPath) Write-Error 'Access is denied.' -Category PermissionDenied }");
  await assert.rejects(refused.tasks([]), /Task Scheduler could not be read: Access is denied/);
});

test('the task read tells whose a task is, whether its logon trigger is on and how its last run ended', { skip: process.platform !== 'win32' }, async () => {
  const h = scheduled(`
function Get-ScheduledTask { [CmdletBinding()]param($TaskPath)
  foreach ($t in @(@('agenv-mine', [Security.Principal.WindowsIdentity]::GetCurrent().Name, $true), @('agenv-theirs', 'S-1-5-21-1-2-3-1009', $false))) {
    [pscustomobject]@{ TaskName = $t[0]; TaskPath = '\\'; State = 'Ready'; Actions = @(@{ Execute = 'x' }); Settings = @{}; Principal = @{ UserId = $t[1] }
      Triggers = @([pscustomobject]@{ Enabled = $t[2]; CimClass = @{ CimClassName = 'MSFT_TaskLogonTrigger' } }) } }
  [pscustomobject]@{ TaskName = 'agenv-elsewhere'; TaskPath = '\\other\\' } }
function Get-ScheduledTaskInfo { [CmdletBinding()]param([Parameter(ValueFromPipeline)]$InputObject) process { [pscustomobject]@{ LastTaskResult = [uint32]267011 } } }`);
  assert.deepEqual((await h.tasks([])).map((t) => [t.name, t.otherAccount, t.logon, t.lastResult]), [['agenv-mine', false, true, 267011], ['agenv-theirs', true, false, 267011]]);
});

test('a start command whose absolute program is not there is reported before a task is made for it', { skip: process.platform !== 'win32' }, async () => {
  const h = realHost({ platform: 'win32', env: process.env }, { run });
  assert.equal(await h.resolve(process.execPath), process.execPath);
  assert.equal(await h.resolve(process.execPath + '.gone'), null);
});
