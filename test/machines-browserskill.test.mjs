import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../bin/agenv.mjs';
import { run } from '../src/runtime.mjs';
import { browserSkillKit, browserSkillSteps, setUpBrowserSkill } from '../src/machines/browserskill.mjs';

// BrowserSkill on a machine the kit sets up. Nothing here reaches a network or registers a task: the installer's address is a server on
// this machine that serves a stand-in installer, and the task step is read as text and parsed as PowerShell.
const KIT = browserSkillKit();
const powershell = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : null;
const windowsOnly = { skip: !powershell && 'the steps are Windows PowerShell' };
const scratch = (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-bsk-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return dir;
};
const ENV = { AGENV_STATE_ROOT: path.join(os.tmpdir(), 'agenv-bsk-test-unused') };
// The machine's own environment minus its PATH (any spelling of the name) and home, so a bsk already installed here is never found or touched.
const isolated = (home) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(path|userprofile|home)$/i.test(k))), USERPROFILE: home, HOME: home, Path: path.join(process.env.SystemRoot, 'System32') });
const step = (name) => browserSkillSteps(KIT).find((s) => s.name === name);
const extensionId = new URL(KIT.extensionStoreUrl).pathname.split('/').at(-1);

function chromeFixture(t, { profiles, online = 1, operable = true }) {
  const home = scratch(t);
  const local = path.join(home, 'AppData', 'Local');
  const chrome = path.join(local, 'Google', 'Chrome', 'User Data');
  const env = { ...isolated(home), LOCALAPPDATA: local };
  const json = (file, data) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(data));
  };
  if (profiles !== undefined) json(path.join(local, 'agenv', 'browser-skill.json'), { chromeProfiles: profiles });
  const status = { daemon_version: KIT.version, ws_port: KIT.daemonPort, browsers: Array.from({ length: online }, (_, index) => ({ browser_name: 'chrome', instance_id: 'browser-' + index })) };
  const bin = path.join(home, '.local', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'bsk.cmd'), [
    '@echo off',
    `if "%1"=="--version" (echo bsk ${KIT.version} & exit /b 0)`,
    `if "%1"=="status" (echo ${JSON.stringify(status)} & exit /b 0)`,
    `if "%1"=="open" (exit /b ${operable ? 0 : 1})`,
    'if "%1"=="click" (exit /b 0)',
    'if "%1"=="snapshot" (echo BrowserSkill probe complete & exit /b 0)',
    'if "%1"=="close" (exit /b 0)',
    'exit /b 2',
  ].join('\r\n'));
  return {
    chrome,
    json,
    preferences: (dir, file, extension) => json(path.join(chrome, dir, file), {
      extensions: { settings: extension ? { [extensionId]: { location: 1, path: '1.0.0_0', ...extension } } : {} },
    }),
    setup: () => setUpBrowserSkill({
      kit: KIT,
      command: (script) => {
        // No installation, task registration or shortcut writes. Run the real read-back steps on the fake profile tree.
        if (['install', 'daemon', 'shortcut'].some((name) => step(name).script === script)) script = 'exit 0';
        return { executable: powershell, args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], env };
      },
    }),
  };
}

test('a connected browser does not hide the configured Chrome profile missing BrowserSkill', windowsOnly, async (t) => {
  const f = chromeFixture(t, { profiles: ['Default', 'Profile 7', 'Profile 11'] });
  f.json(path.join(f.chrome, 'Local State'), { profile: { info_cache: {
    Default: { name: 'Everyday' }, 'Profile 7': { name: '작업' }, 'Profile 11': { name: 'Review' }, 'Profile 42': { name: 'Personal' },
  } } });
  f.preferences('Default', 'Secure Preferences', { disable_reasons: [] });
  f.preferences('Profile 7', 'Preferences', null);
  f.preferences('Profile 11', 'Preferences', { state: 1 });
  f.preferences('Profile 42', 'Secure Preferences', null);
  const result = await f.setup();
  const text = result.lines.join('\n');
  assert.match(text, /작업 \(Profile 7\).*not installed/);
  assert.equal(result.browsers, 1);
  assert.equal(result.ok, false);
  assert.equal(result.needsAction, true);
  assert.match(result.next, /작업 \(Profile 7\).*Add to Chrome/);
  assert.equal(result.lines.filter((line) => line.includes('Add to Chrome')).length, 1);
  assert.doesNotMatch(result.next, /Everyday|Review/);
  assert.doesNotMatch(text, /Profile 42|Personal/);
});

test('modern and legacy disablement count even with package files and a stale enabled entry', windowsOnly, async (t) => {
  const f = chromeFixture(t, { profiles: ['Profile 4', 'Profile 5'] });
  f.preferences('Profile 4', 'Secure Preferences', { disable_reasons: [1] });
  f.preferences('Profile 4', 'Preferences', { state: 1 });
  f.json(path.join(f.chrome, 'Profile 4', 'Extensions', extensionId, '1.0.0_0', 'manifest.json'), {});
  f.preferences('Profile 5', 'Preferences', { state: 0, disable_reasons: 1 });
  const result = await f.setup();
  assert.deepEqual(result.profiles.map(({ directory, status }) => [directory, status]), [['Profile 4', 'disabled'], ['Profile 5', 'disabled']]);
  assert.equal(result.needsAction, true);
  assert.match(result.next, /Profile 4, Profile 5.*turn on BrowserSkill/);
  assert.doesNotMatch(result.lines.join('\n'), /Add to Chrome/);
});

test('closed Chrome profiles can all be enabled with no browser connected to the daemon', windowsOnly, async (t) => {
  const f = chromeFixture(t, { profiles: ['Default', 'Profile 4'], online: 0 });
  f.preferences('Default', 'Secure Preferences', {});
  f.json(path.join(f.chrome, 'Profile 4', 'Secure Preferences'), {});
  f.preferences('Profile 4', 'Preferences', { state: 1 });
  const result = await f.setup();
  assert.equal(result.ok, true);
  assert.equal(result.browsers, 0);
  assert.equal(result.next, null);
  assert.deepEqual(result.profiles.map((p) => p.status), ['enabled', 'enabled']);
  assert.match(result.lines.join('\n'), /No browser is currently connected/);
});

test('a connected Chrome must actually let BrowserSkill operate a page', windowsOnly, async (t) => {
  const f = chromeFixture(t, { profiles: ['Default'], operable: false });
  f.preferences('Default', 'Secure Preferences', { disable_reasons: [] });
  const result = await f.setup();
  assert.equal(result.ok, false);
  assert.equal(result.browsers, 1);
  assert.match(result.error, /could not observe the loopback page/);
});

test('BrowserSkill reports the observed synthetic click in connected Chrome', windowsOnly, async (t) => {
  const f = chromeFixture(t, { profiles: ['Default'] });
  f.preferences('Default', 'Secure Preferences', { disable_reasons: [] });
  const result = await f.setup();
  assert.equal(result.ok, true);
  assert.match(result.lines.join('\n'), /controlled the loopback page in 1 connected Chrome/);
});

test('inconclusive profile data and Chrome blocklisting never look like an install prompt', windowsOnly, async (t) => {
  const f = chromeFixture(t, { profiles: ['Profile 2', 'Profile 3', 'Profile 4', 'Profile 5', 'Profile 6'] });
  f.json(path.join(f.chrome, 'Profile 2', 'Extensions', extensionId, '1.0.0_0', 'manifest.json'), {});
  f.preferences('Profile 4', 'Preferences', { state: 1 });
  writeFileSync(path.join(f.chrome, 'Profile 4', 'Secure Preferences'), 'not valid JSON');
  f.preferences('Profile 5', 'Secure Preferences', { disable_reasons: [], blacklist_state: 1 });
  f.preferences('Profile 6', 'Secure Preferences', { path: null });
  const result = await f.setup();
  assert.equal(result.ok, false);
  assert.equal(result.next, null);
  assert.deepEqual(result.profiles.map(({ directory, status }) => [directory, status]), [
    ['Profile 2', 'unverified'], ['Profile 3', 'missing-profile'], ['Profile 4', 'unverified'], ['Profile 5', 'blocked'], ['Profile 6', 'unverified'],
  ]);
});

test('a missing settings file or a path instead of a profile directory cannot pass the check', windowsOnly, async (t) => {
  const missing = await chromeFixture(t, {}).setup();
  assert.equal(missing.ok, false);
  assert.match(missing.error, /Set chromeProfiles in .*browser-skill\.json/);
  const badPath = await chromeFixture(t, { profiles: ['Default', '..\\Other Profile'] }).setup();
  assert.equal(badPath.ok, false);
  assert.match(badPath.error, /chromeProfiles must contain directory names, not paths/);
});

test('the pinned version, the installer address and the port are written once, in the product manifest, and every step takes them from it', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.deepEqual(KIT, manifest.machineKit.browserSkill);
  assert.match(KIT.version, /^\d+\.\d+\.\d+$/);
  const all = browserSkillSteps(KIT).map((s) => s.script).join('\n');
  assert.ok(step('install').script.includes("'" + KIT.version + "'") && step('install').script.includes(KIT.installerUrl));
  assert.ok(!/__[A-Z]+__/.test(all), 'every placeholder is filled');
  for (const [file, text] of [['src', readFileSync(new URL('../src/machines/browserskill.mjs', import.meta.url), 'utf8')]]) {
    assert.ok(!text.includes(KIT.version) && !text.includes(String(KIT.daemonPort)), file + ' does not type the pinned values again');
  }
});

test('the daemon task is a per-user logon task named with the product prefix, with no time limit and one instance', () => {
  const text = step('daemon').script;
  assert.match(text, /conhost\.exe/);
  assert.match(text, /--headless powershell\.exe -NoProfile -NonInteractive -EncodedCommand/);
  assert.match(text, /New-ScheduledTaskTrigger -AtLogOn/);
  assert.match(text, /-LogonType Interactive -RunLevel Limited/);
  assert.match(text, /-ExecutionTimeLimit \(\[TimeSpan\]::Zero\)/);
  assert.match(text, /-MultipleInstances IgnoreNew/);
  assert.match(text, /-StartWhenAvailable/);
  assert.match(text, /bsk daemon start --foreground --daemon-idle never;/, 'a daemon no browser has reached yet outlives its idle limit');
  assert.ok(text.includes("'" + KIT.taskName + "-'"));
  assert.ok(KIT.taskName.startsWith(JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')).taskPrefix));
});

test('every step parses as PowerShell', windowsOnly, async () => {
  for (const s of browserSkillSteps(KIT)) {
    const r = await run({
      executable: powershell, timeoutMs: 60_000,
      args: ['-NoProfile', '-NonInteractive', '-Command', '$e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(), [ref]$null, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.Message }; exit 1 }'],
      input: s.script,
    });
    assert.equal(r.exit, 0, s.name + ': ' + r.stdout.text + r.stderr.text);
  }
});

test('the install step runs the installer it was pointed at with the pinned version and ends only when the command line reports that version', windowsOnly, async (t) => {
  const dir = scratch(t);
  const asked = [];
  // The stand-in installer: puts a bsk.cmd that answers --version into the folder the real installer uses.
  const installer = [
    'New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\\.local\\bin" | Out-Null',
    'Set-Content -Path "$env:USERPROFILE\\.local\\bin\\bsk.cmd" -Value ("@echo off`r`necho bsk " + $env:BSK_VERSION)',
  ].join('\n');
  const server = http.createServer((req, res) => { asked.push(req.url); res.end(installer); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const home = path.join(dir, 'home');
  mkdirSync(home);
  const script = browserSkillSteps({ ...KIT, installerUrl: 'http://127.0.0.1:' + server.address().port + '/install.ps1' }).find((s) => s.name === 'install').script;
  const ran = () => run({
    executable: powershell, timeoutMs: 60_000, env: isolated(home),
    args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
  });
  const first = await ran();
  assert.equal(first.exit, 0, first.stdout.text + first.stderr.text);
  assert.match(first.stdout.text, new RegExp('@@agenv-bsk cli bsk ' + KIT.version.replaceAll('.', '\\.')));
  assert.deepEqual(asked, ['/install.ps1'], first.stdout.text + first.stderr.text);
  assert.ok(existsSync(path.join(home, '.local', 'bin', 'bsk.cmd')));
  const second = await ran();
  assert.equal(second.exit, 0);
  assert.equal(asked.length, 1, 'a machine already at the pinned version is not fetched from again');
});

test('agenv machine browser-skill --print writes the steps and the owner\'s one hand, and runs and installs nothing', async () => {
  const out = await main(['machine', 'browser-skill', '--print'], ENV);
  assert.equal(out.exitCode, 0);
  for (const s of browserSkillSteps(KIT)) assert.ok(out.text.includes(s.script.split('\n')[0]) || out.text.includes(s.name), s.name);
  assert.ok(out.text.includes(KIT.extensionStoreUrl), 'the store link is given for the extension, the one step the owner does');
  assert.equal((await main(['machine', 'browser-skill'], ENV)).exitCode, 2, 'without --host it asks for one');
});
