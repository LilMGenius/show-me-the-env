// The profile's windowsSettings list (src/list-windows-settings.mjs): save records what is on and never a guess, load
// turns on what is missing in one elevated process, and a setting this machine cannot take is a note on the list. The
// machine is a stand-in (ctx.windowsHost), so no test reads or changes the Windows it runs on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { load } from '../src/commands/load.mjs';
import { save } from '../src/commands/save.mjs';
import { openJournal } from '../src/journal.mjs';
import { WINDOWS_SETTINGS } from '../src/list-windows-settings.mjs';
import { SCRIPT } from '../src/platform/windows-settings.mjs';
import { planLists, readLists } from '../src/profiles/lists.mjs';
import { run } from '../src/runtime.mjs';
import { validate } from '../src/schema.mjs';

const FEATURES = WINDOWS_SETTINGS.slice(0, 5);
const ELEVATED = WINDOWS_SETTINGS.filter((n) => n !== 'winget-tar');
const AUTO = ' NOEXECUTE=OPTIN  HYPERVISORLAUNCHTYPE=AUTO';
const WINGET = path.join('AppData', 'Local', 'Packages', 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe', 'LocalState', 'settings.json');
const states = (state) => Object.fromEntries(FEATURES.map((n) => [n, state]));
const ON = { features: states(1), hypervisor: true, virtualization: false, startOptions: AUTO, longPaths: 1, bitlocker: 1 };
const TAR = '{ "installBehavior": { "archiveExtractionMethod": "tar" } }';

// A machine with every setting off, unless seen says otherwise. What apply turns on reads back only after a restart,
// long paths aside; refuse names a change that fails and why, and decline is a prompt answered with no.
function machine(t, { seen = {}, winget = '{}', refuse = {}, decline = null, platform = 'win32', settings = WINDOWS_SETTINGS } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-windows-settings-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [home, dataRoot, stateRoot] = ['home', 'data', 'state'].map((d) => path.join(root, d));
  const wingetFile = path.join(home, WINGET);
  mkdirSync(winget === null ? home : path.dirname(wingetFile), { recursive: true });
  if (winget !== null) writeFileSync(wingetFile, winget);
  mkdirSync(dataRoot);
  const manifest = path.join(dataRoot, 'manifest.json');
  writeFileSync(manifest, JSON.stringify({ files: [], dirs: [], ...(settings ? { windowsSettings: settings } : {}) }, null, 2) + '\n');
  const now = { features: states(2), hypervisor: false, virtualization: true, startOptions: ' NOEXECUTE=OPTIN', longPaths: 0, bitlocker: 2, pending: [], ...seen };
  const prompts = [];
  let reads = 0;
  const windowsHost = {
    async read() { reads++; if (now.error) throw new Error(now.error); return structuredClone(now); },
    async apply(names) {
      prompts.push(names);
      if (decline) throw new Error(decline);
      return Object.fromEntries(names.map((n) => {
        if (refuse[n]) return [n, { reason: refuse[n], restart: false }];
        if (n === 'long-paths') now.longPaths = 1; else now.pending.push(n);
        return [n, { reason: null, restart: n !== 'long-paths' }];
      }));
    },
  };
  const env = { PATH: '', HOME: home, USERPROFILE: home, AGENV_STATE_ROOT: stateRoot };
  let journal = null;
  const m = { home, stateRoot, platform, arch: 'x64', env, ctx: { windowsHost }, journal: () => (journal ??= openJournal({ stateRoot, home })) };
  const profile = { windowsSettings: settings };
  return {
    now, prompts, wingetFile, reads: () => reads,
    listed: () => JSON.parse(readFileSync(manifest, 'utf8')).windowsSettings,
    load: (values = {}) => load({ 'data-root': dataRoot, ...values }, m),
    save: (values = {}) => save({ 'data-root': dataRoot, ...values }, m),
    plan: () => planLists({ profile, ctx: { ...m.ctx, home, platform, env } }),
    read: () => readLists({ profile, ctx: { ...m.ctx, home, platform, env }, file: () => null }),
  };
}
const planned = (lists) => lists.desired.map((d) => d.inputs.item).sort();
const sorted = (names) => [...names].sort();

test('save records every setting that is on once the profile names the list, and only those', async (t) => {
  const all = machine(t, { seen: ON, winget: TAR, settings: [] });
  const preview = await all.save();
  assert.deepEqual(sorted(preview.preview.listChanges.find((l) => l.key === 'windowsSettings').added), sorted(WINDOWS_SETTINGS));
  assert.equal((await all.save({ approve: preview.preview.digest })).exitCode, 0);
  assert.deepEqual(sorted(all.listed()), sorted(WINDOWS_SETTINGS));
  assert.equal((await all.save()).status, 'satisfied');
  const some = machine(t, { seen: { features: { ...states(2), Containers: 1 }, longPaths: 1 } });
  assert.deepEqual((await some.read()).values.windowsSettings, ['Containers', 'long-paths']);
});

test('save changes nothing and asks Windows nothing until the profile names the list', async (t) => {
  const m = machine(t, { seen: ON, winget: TAR, settings: null });
  assert.equal((await m.save()).status, 'satisfied');
  assert.equal(m.reads(), 0);
});

test('a reading that cannot be made leaves the saved list with its reason and plans nothing', async (t) => {
  for (const [options, why] of [
    [{ seen: { ...ON, features: { ...states(1), Containers: 4 } } }, /no usable state for the feature Containers/],
    [{ seen: { ...ON, hypervisor: null } }, /started the hypervisor at boot/],
    [{ seen: { ...ON, startOptions: null } }, /started the hypervisor at boot/],
    [{ seen: { error: 'Access denied' } }, /Access denied/],
    [{ seen: ON, winget: '{ "installBehavior": ' }, /winget settings file cannot be read/],
  ]) {
    const m = machine(t, options);
    const { values, skipped } = await m.read();
    assert.equal('windowsSettings' in values, false);
    assert.match(skipped[0].reason, why);
    const lists = await m.plan();
    assert.deepEqual(lists.desired.map((d) => d.block?.code), ['list-unreadable']);
  }
});

test('Hyper-V at boot is on only with the boot option and a running hypervisor', async (t) => {
  for (const [hypervisor, startOptions, on] of [[true, AUTO, true], [true, ' NOEXECUTE=OPTIN', false], [false, AUTO, false], [true, ' HYPERVISORLAUNCHTYPE=OFF', false]]) {
    const { values } = await machine(t, { seen: { hypervisor, startOptions } }).read();
    assert.equal(values.windowsSettings.includes('hypervisor-at-boot'), on, hypervisor + startOptions);
  }
});

test('a machine that holds every setting has nothing to load, whatever BitLocker says', async (t) => {
  const m = machine(t, { seen: ON, winget: TAR });
  const out = await m.load();
  assert.equal(out.status, 'satisfied');
  assert.deepEqual(out.lists.find((l) => l.key === 'windowsSettings'), { key: 'windowsSettings', declared: 8, present: 8, missing: 0 });
});

test('one load turns on every missing setting behind one administrator prompt and says what needs a restart', async (t) => {
  const m = machine(t);
  const preview = await m.load();
  assert.equal(preview.plan.actions.length, WINDOWS_SETTINGS.length);
  assert.deepEqual(m.prompts, [], 'a preview asks for nothing');
  const done = await m.load({ approve: preview.plan.digest });
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.deepEqual(m.prompts.map(sorted), [sorted(ELEVATED)]);
  assert.deepEqual(sorted(done.restartNeeded), sorted(ELEVATED.filter((n) => n !== 'long-paths')));
  assert.match(done.lines.at(-1), /^restart Windows to finish .*hypervisor-at-boot.*; agenv does not restart it$/);
  assert.ok(done.lines.some((l) => /long-paths.*a program started before this may not see it/.test(l)));
});

test('a setting that waits for a restart is not planned again, stays in a save, and keeps the machine from matching', async (t) => {
  const m = machine(t);
  await m.load({ approve: (await m.load()).plan.digest });
  const second = await m.load();
  assert.deepEqual([second.status, second.exitCode, second.plan.actions], ['needs-restart', 3, []]);
  assert.deepEqual(sorted(second.check.restart), sorted(ELEVATED.filter((n) => n !== 'long-paths')));
  assert.equal(second.check.matches, false);
  assert.equal(second.lines.some((l) => /already matches/.test(l)), false);
  assert.ok(second.lines.some((l) => /^restart Windows to finish .*VirtualMachinePlatform/.test(l)), second.lines.join('\n'));
  assert.match(second.lists.find((l) => l.key === 'windowsSettings').note, /^waiting for a restart: .*VirtualMachinePlatform/);
  assert.equal((await m.save()).status, 'satisfied');
});

test('--pick and --defer decide which settings the one elevated process gets', async (t) => {
  const picked = machine(t);
  const pick = ['windowsSettings long-paths', 'windowsSettings Containers'];
  await picked.load({ pick, approve: (await picked.load({ pick })).plan.digest });
  assert.deepEqual(picked.prompts.map(sorted), [['Containers', 'long-paths']]);
  const deferred = machine(t);
  const defer = ['windowsSettings hypervisor-at-boot'];
  await deferred.load({ defer, approve: (await deferred.load({ defer })).plan.digest });
  assert.deepEqual(deferred.prompts.map(sorted), [sorted(ELEVATED.filter((n) => n !== 'hypervisor-at-boot'))]);
  const unelevated = machine(t);
  const tar = ['windowsSettings winget-tar'];
  await unelevated.load({ pick: tar, approve: (await unelevated.load({ pick: tar })).plan.digest });
  assert.deepEqual(unelevated.prompts, []);
});

test('a declined prompt fails each elevated setting with its reason and is not shown again', async (t) => {
  const m = machine(t, { decline: 'The operation was canceled by the user' });
  const done = await m.load({ approve: (await m.load()).plan.digest });
  assert.equal(done.exitCode, 5);
  assert.equal(m.prompts.length, 1);
  assert.equal(done.results.filter((r) => r.status === 'failed' && /canceled by the user/.test(r.summary)).length, ELEVATED.length);
  assert.equal(done.results.filter((r) => r.status === 'changed').length, 1);
  assert.equal(done.restartNeeded, undefined);
});

test('a setting Windows refuses fails alone', async (t) => {
  const m = machine(t, { refuse: { Containers: 'The source files could not be found' } });
  const done = await m.load({ approve: (await m.load()).plan.digest });
  assert.deepEqual(done.results.filter((r) => r.status === 'failed').map((r) => r.summary), ['windowsSettings Containers: The source files could not be found']);
  assert.equal(done.restartNeeded.includes('Containers'), false);
});

test('a feature the Windows edition lacks is no action and keeps the machine from matching', async (t) => {
  const { 'Microsoft-Hyper-V-All': none, ...features } = states(1);
  const m = machine(t, { seen: { ...ON, features: { ...features, 'Containers-DisposableClientVM': 3 } }, winget: TAR });
  const out = await m.load();
  assert.deepEqual([out.status, out.exitCode, out.plan.actions], ['unsupported', 5, []]);
  assert.deepEqual(out.check.unsupported, [
    { target: 'windowsSettings Microsoft-Hyper-V-All', reason: 'this Windows edition does not have it' },
    { target: 'windowsSettings Containers-DisposableClientVM', reason: 'Windows reports it as absent here' },
  ]);
  assert.equal(out.check.matches, false);
  assert.equal(out.lines.some((l) => /already matches/.test(l)), false);
  const row = out.lists.find((l) => l.key === 'windowsSettings');
  assert.equal(row.cannot, 2);
  assert.match(row.note, /not possible here: Microsoft-Hyper-V-All \(this Windows edition does not have it\), Containers-DisposableClientVM \(Windows reports it as absent here\)/);
});

test('a load that turned on all this Windows takes still names what it cannot have, and a pick of the rest ends well', async (t) => {
  const { 'Microsoft-Hyper-V-All': none, ...features } = states(2);
  const world = () => machine(t, { seen: { features }, settings: ['Microsoft-Hyper-V-All', 'long-paths'] });
  const whole = world();
  const done = await whole.load({ approve: (await whole.load()).plan.digest });
  assert.deepEqual(done.results.map((r) => r.status), ['changed']);
  assert.deepEqual([done.status, done.exitCode, done.check.unsupported.map((u) => u.target)], ['failed', 5, ['windowsSettings Microsoft-Hyper-V-All']]);
  const some = world();
  const pick = ['windowsSettings long-paths'];
  const picked = await some.load({ pick, approve: (await some.load({ pick })).plan.digest });
  assert.deepEqual([picked.status, picked.exitCode, picked.check.matches], ['changed', 0, false]);
});

test('virtualization turned off in the firmware keeps only the settings that need it out of the plan', async (t) => {
  const off = await machine(t, { seen: { virtualization: false } }).plan();
  assert.deepEqual(planned(off), ['Containers', 'Microsoft-Windows-Subsystem-Linux', 'long-paths', 'winget-tar']);
  assert.match(off.report[0].note, /VirtualMachinePlatform \(virtualization is turned off in the firmware\)/);
  // While a hypervisor runs the same flag reads false and means nothing.
  const running = await machine(t, { seen: { virtualization: false, hypervisor: true } }).plan();
  assert.deepEqual(planned(running), sorted(WINDOWS_SETTINGS));
});

test('the boot setting is changed only while BitLocker is off', async (t) => {
  assert.ok(planned(await machine(t, { seen: { bitlocker: 2 } }).plan()).includes('hypervisor-at-boot'));
  for (const [bitlocker, why] of [[1, 'is on'], [3, 'is encrypting'], [4, 'is decrypting'], [5, 'is suspended'], [6, 'has it locked'], [0, 'cannot be read'], [null, 'cannot be read']]) {
    const lists = await machine(t, { seen: { bitlocker } }).plan();
    assert.deepEqual(planned(lists), sorted(WINDOWS_SETTINGS.filter((n) => n !== 'hypervisor-at-boot')));
    assert.match(lists.report[0].note, new RegExp('hypervisor-at-boot \\(.*BitLocker.*' + why + '.*left alone\\)'));
  }
});

test('on macOS and Linux the list plans nothing, stays as saved and asks nothing', async (t) => {
  for (const platform of ['darwin', 'linux']) {
    const m = machine(t, { platform });
    assert.deepEqual((await m.plan()).desired, []);
    assert.deepEqual((await m.read()).values.windowsSettings, WINDOWS_SETTINGS);
    assert.equal(m.reads(), 0);
  }
});

test('winget takes tar and keeps every other key and comment', async (t) => {
  const pick = ['windowsSettings winget-tar'];
  const after = async (winget) => {
    const m = machine(t, { winget });
    const done = await m.load({ pick, approve: (await m.load({ pick })).plan.digest });
    assert.equal(done.exitCode, 0, done.lines.join('\n'));
    return readFileSync(m.wingetFile, 'utf8');
  };
  assert.equal(await after('{\n    "$schema": "https://example.invalid/a.json",\n\n    // "source": { },\n}\n'),
    '{\n    "$schema": "https://example.invalid/a.json",\n    "installBehavior": {\n        "archiveExtractionMethod": "tar"\n    },\n\n    // "source": { },\n}\n');
  assert.equal(await after('{\n  "installBehavior": {\n    "scope": "user" /* mine */\n  }\n}\n'),
    '{\n  "installBehavior": {\n    "scope": "user",\n    "archiveExtractionMethod": "tar" /* mine */\n  }\n}\n');
  assert.equal(await after('{ "visual": {}, "installBehavior": { "archiveExtractionMethod": "shellApi" } }'),
    '{ "visual": {}, "installBehavior": { "archiveExtractionMethod": "tar" } }');
  const without = await machine(t, { winget: null }).plan();
  assert.equal(planned(without).includes('winget-tar'), false);
  assert.match(without.report[0].note, /winget-tar \(winget has no settings folder for this user\)/);
});

test('every setting the profile schema takes is one a load turns on and reads back, and save records no other', async (t) => {
  const taken = JSON.parse(readFileSync(new URL('../schemas/profile-manifest.schema.json', import.meta.url), 'utf8')).properties.windowsSettings.items.enum;
  const m = machine(t, { settings: taken });
  const done = await m.load({ approve: (await m.load()).plan.digest });
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.deepEqual(sorted((await m.read()).values.windowsSettings), sorted(taken));
  assert.equal(validate('profile-manifest', { windowsSettings: ['developer-mode'] }).ok, false);
});

// The real script with the elevation and every change replaced: its child, payload, pipe and answer run as shipped.
test('the elevated process answers for each change over its pipe', { skip: process.platform !== 'win32' && 'Windows PowerShell exists only on Windows' }, async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-elevated-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shipped = readFileSync(SCRIPT, 'utf8');
  const start = "$env:PSModulePath = \"$PSHOME\\Modules\"";
  assert.equal(shipped.split(start).length, 2);
  assert.equal(shipped.split(' -Verb RunAs').length, 2);
  // bcdedit and wsl.exe are started by path, so each path becomes a stand-in that reports what it was given.
  const tools = ['& "$system\\bcdedit.exe"', '& "$system\\wsl.exe"'];
  for (const tool of tools) assert.equal(shipped.split(tool).length, 2);
  const fakes = start + "\nfunction Enable-WindowsOptionalFeature { [CmdletBinding()] param($FeatureName, [switch]$Online, [switch]$All, [switch]$NoRestart) if ($FeatureName -eq 'Containers') { throw 'no payload' }; [pscustomobject]@{ RestartNeeded = $false } }"
    + '\nfunction New-ItemProperty { [CmdletBinding()] param($LiteralPath, $Name, $Value, $PropertyType, [switch]$Force) }'
    + "\nfunction Get-WindowsOptionalFeature { [CmdletBinding()] param($FeatureName, [switch]$Online) [pscustomobject]@{ State = 'Enabled' } }"
    + '\nfunction Use-StandIn { "got $args"; $global:LASTEXITCODE = 3 }';
  const file = path.join(dir, 'windows-settings.ps1');
  writeFileSync(file, tools.reduce((text, tool) => text.replace(tool, 'Use-StandIn'), shipped.replace(start, () => fakes).replace(' -Verb RunAs', '')));
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = await run({ executable: powershell, args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, '-Mode', 'apply', '-Names', 'VirtualMachinePlatform,Containers,long-paths,hypervisor-at-boot,wsl-install,wsl-update'], timeoutMs: 60_000 });
  assert.equal(r.exit, 0, r.stderr.text);
  assert.deepEqual(JSON.parse(r.stdout.text), {
    VirtualMachinePlatform: { reason: null, restart: false },
    Containers: { reason: 'no payload', restart: false },
    'long-paths': { reason: null, restart: false },
    'hypervisor-at-boot': { reason: 'bcdedit exited 3. got /set hypervisorlaunchtype auto', restart: false },
    'wsl-install': { reason: 'wsl.exe exited 3. got --install --no-distribution', restart: false },
    'wsl-update': { reason: 'wsl.exe exited 3. got --update', restart: false },
  });
});
