// agenv load puts the product's desktop launchers on the Desktop as bootstrap's copy-desktop-launchers.ps1
// does for a checkout: one action per launcher of this platform that is missing or not the product's file,
// applied only with the plan's digest, and nothing to do the next time. A Desktop file that may be a
// person's edit is planned as blocked and kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSupport } from '../src/inventory.mjs';
import { sha256 } from '../src/canonical.mjs';
import { openJournal } from '../src/journal.mjs';
import { applyLoad, planLoad } from '../src/profiles/load.mjs';
import { rollback } from '../src/rollback.mjs';
import { run } from '../src/runtime.mjs';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(app, 'bin', 'agenv.mjs');
const windows = process.platform === 'win32';
// Imported where it is used, so a tree without the module fails each test on its own.
const launchers = () => import('../src/desktop-launchers.mjs');

const PAIRS = [{ windows: 'launchers/alpha.cmd', posix: 'launchers/alpha.command' }, { windows: 'launchers/beta.cmd', posix: 'launchers/beta.command' }];
const own = (pair) => (windows ? pair.windows : pair.posix);
const ALPHA = path.basename(own(PAIRS[0]));

// A product with two launcher pairs, a home with its own Desktop (not this account's, so the account's
// Desktop is never read), an empty profile and a journal. The temp folder is named in its long form, since
// a hosted runner's TEMP is an 8.3 alias.
function world(t) {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv-launchers-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const w = { root, product: path.join(root, 'product'), home: path.join(root, 'home'), dataRoot: path.join(root, 'profile'), stateRoot: path.join(root, 'state') };
  w.desktop = path.join(w.home, 'Desktop');
  for (const dir of [path.join(w.product, 'launchers'), w.desktop, w.dataRoot]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(w.product, 'manifest.json'), JSON.stringify({ desktopLaunchers: PAIRS }));
  for (const pair of PAIRS) for (const file of Object.values(pair)) writeFileSync(path.join(w.product, file), 'echo ' + path.basename(file) + ' 1\n');
  w.journal = openJournal({ stateRoot: w.stateRoot, home: w.home });
  return w;
}

async function found(w, platform = process.platform) {
  const { planDesktopLaunchers } = await launchers();
  return planDesktopLaunchers({ applicationRoot: w.product, home: w.home, platform, env: process.env, receipts: () => w.journal.operations() });
}
const plan = async (w) => planLoad({ dataRoot: w.dataRoot, profile: { files: [], dirs: [] }, home: w.home, support: loadSupport(), launchers: await found(w) });
const apply = (w, planned, runId) => applyLoad({ planned, approval: planned.digest, stateRoot: w.stateRoot, journal: w.journal, runId });
const actionFor = (planned, name) => planned.plan.actions.find((a) => path.basename(a.action.inputs.desktop) === name);

// The Desktop entry runs the product's launcher: on Windows it is that file (the same volume serial and file
// id), elsewhere an executable copy of its bytes.
function assertPlaced(product, desktop, rel) {
  const placed = path.join(desktop, path.basename(rel));
  const source = path.join(product, rel);
  if (windows) {
    const [a, b] = [placed, source].map((f) => statSync(f, { bigint: true }));
    assert.ok(a.dev === b.dev && a.ino === b.ino, placed + ' is not a hardlink to ' + source);
  } else {
    assert.deepEqual(readFileSync(placed), readFileSync(source));
    assert.ok(statSync(placed).mode & 0o100, placed + ' is not executable');
  }
}

// An update writes the product's file anew, as npm and git do, which severs a Windows hardlink.
function update(file, text) {
  writeFileSync(file + '.new', text);
  renameSync(file + '.new', file);
}

test('load plans each launcher the Desktop lacks, places it only once approved, and has nothing to do the next time', async (t) => {
  const w = world(t);
  const planned = await plan(w);
  assert.deepEqual(planned.plan.actions.map((a) => path.basename(a.action.inputs.desktop)).sort(), PAIRS.map((p) => path.basename(own(p))).sort());
  assert.deepEqual(readdirSync(w.desktop), [], 'a plan changes nothing');
  const r = await apply(w, planned);
  assert.deepEqual(r.results.map((x) => x.status), ['changed', 'changed']);
  for (const pair of PAIRS) assertPlaced(w.product, w.desktop, own(pair));
  assert.deepEqual((await plan(w)).plan.actions, []);
});

test('a launcher an update rewrote in the product is replaced on the Desktop, which held a version agenv installed', async (t) => {
  const w = world(t);
  await apply(w, await plan(w));
  update(path.join(w.product, own(PAIRS[0])), 'echo alpha 2\n');
  const planned = await plan(w);
  assert.deepEqual(planned.plan.actions.map((a) => [path.basename(a.action.inputs.desktop), a.requires]), [[ALPHA, 'none']]);
  const r = await apply(w, planned);
  assert.equal(r.exitCode, 0, JSON.stringify(r.results));
  assertPlaced(w.product, w.desktop, own(PAIRS[0]));
});

test('a Desktop file that is no version agenv knows is planned as blocked, naming it, and stays as it was', async (t) => {
  const w = world(t);
  const placed = path.join(w.desktop, ALPHA);
  writeFileSync(placed, 'echo my own launcher\n');
  const planned = await plan(w);
  const action = actionFor(planned, ALPHA);
  assert.deepEqual([action.requires, action.blocked.status, action.blocked.code], ['blocked', 'conflict', 'launcher-edited']);
  assert.ok(action.blocked.reason.includes(path.join('{HOME}', 'Desktop', ALPHA)), action.blocked.reason);
  const r = await apply(w, planned);
  assert.equal(readFileSync(placed, 'utf8'), 'echo my own launcher\n');
  assert.equal(r.exitCode, 4);
});

test('a Desktop copy of a version the product checkout committed is replaced', async (t) => {
  const w = world(t);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=Example', '-c', 'user.email=example@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: w.product, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'first launchers');
  update(path.join(w.product, own(PAIRS[0])), 'echo alpha 2\n');
  git('commit', '-q', '-am', 'second alpha');
  writeFileSync(path.join(w.desktop, ALPHA), 'echo ' + ALPHA + ' 1\n');
  const planned = await plan(w);
  assert.equal(actionFor(planned, ALPHA).requires, 'none', JSON.stringify(actionFor(planned, ALPHA).blocked));
  const r = await apply(w, planned);
  assert.equal(r.exitCode, 0, JSON.stringify(r.results));
  assertPlaced(w.product, w.desktop, own(PAIRS[0]));
});

test('a Desktop file written after the plan is a conflict and is kept', async (t) => {
  const w = world(t);
  const planned = await plan(w);
  const placed = path.join(w.desktop, ALPHA);
  writeFileSync(placed, 'echo written after the plan\n');
  const r = await apply(w, planned);
  assert.equal(r.results[planned.plan.actions.indexOf(actionFor(planned, ALPHA))].status, 'conflict');
  assert.equal(readFileSync(placed, 'utf8'), 'echo written after the plan\n');
});

test('rolling back a load puts back the Desktop file a launcher replaced and leaves the product as it is', async (t) => {
  const w = world(t);
  await apply(w, await plan(w));
  const file = path.join(w.product, own(PAIRS[0]));
  update(file, 'echo alpha 2\n');
  await apply(w, await plan(w), 'launcher-update');
  assert.deepEqual(rollback({ journal: w.journal, runId: 'launcher-update' }).map((x) => x.status), ['changed']);
  assert.equal(readFileSync(path.join(w.desktop, ALPHA), 'utf8'), 'echo ' + ALPHA + ' 1\n');
  assert.equal(readFileSync(file, 'utf8'), 'echo alpha 2\n');
});

test('a Desktop shortcut to the launcher gives way to the launcher itself', { skip: !windows && 'a shortcut is a Windows file' }, async (t) => {
  const w = world(t);
  const lnk = path.join(w.desktop, 'alpha.lnk');
  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const made = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:AGENV_TEST_LNK); $s.TargetPath = $env:AGENV_TEST_TARGET; $s.Save()'], { env: { ...process.env, AGENV_TEST_LNK: lnk, AGENV_TEST_TARGET: path.join(w.product, PAIRS[0].windows) }, encoding: 'utf8', windowsHide: true });
  assert.equal(made.status, 0, made.stderr);
  const planned = await plan(w);
  assert.equal(actionFor(planned, 'alpha.cmd').action.inputs.shortcut, path.join('{HOME}', 'Desktop', 'alpha.lnk'));
  const r = await apply(w, planned);
  assert.equal(r.exitCode, 0, JSON.stringify(r.results));
  assert.equal(existsSync(lnk), false);
  assertPlaced(w.product, w.desktop, PAIRS[0].windows);
  assert.deepEqual((await plan(w)).plan.actions, []);
});

test('a wrapper copy-desktop-launchers.ps1 -Shortcut wrote is kept while it runs the launcher and replaced once it runs another', { skip: windows && 'the wrapper is the macOS and Linux form' }, async (t) => {
  const w = world(t);
  const wrapper = (file) => "#!/bin/bash\nexec /bin/bash '" + file.replaceAll("'", `'"'"'`) + "' \"$@\"\n";
  writeFileSync(path.join(w.desktop, 'alpha.command'), wrapper(path.join(w.product, 'launchers', 'alpha.command')));
  writeFileSync(path.join(w.desktop, 'beta.command'), wrapper(path.join(w.root, 'moved checkout', 'launchers', 'beta.command')));
  const planned = await plan(w);
  assert.deepEqual(planned.plan.actions.map((a) => [path.basename(a.action.inputs.desktop), a.action.inputs.change]), [['beta.command', 'replace']]);
});

test('on Linux the launchers go to the Desktop user-dirs.dirs names', async (t) => {
  const w = world(t);
  mkdirSync(path.join(w.home, '.config'));
  writeFileSync(path.join(w.home, '.config', 'user-dirs.dirs'), '# written by xdg-user-dirs-update\nXDG_DESKTOP_DIR="$HOME/Schreibtisch"\n');
  mkdirSync(path.join(w.home, 'Schreibtisch'));
  assert.deepEqual((await found(w, 'linux')).map((e) => path.dirname(e.destination)), [path.join(w.home, 'Schreibtisch'), path.join(w.home, 'Schreibtisch')]);
});

test('a machine without a Desktop folder gets no launchers and no Desktop', async (t) => {
  const w = world(t);
  rmSync(w.desktop, { recursive: true });
  assert.deepEqual((await plan(w)).plan.actions, []);
  assert.equal(existsSync(w.desktop), false);
});

test('agenv load on a home with a Desktop places the product launchers once approved, then has nothing to load', async (t) => {
  // On the checkout's volume, where a Windows hardlink reaches the product's files: a hosted runner's
  // RUNNER_TEMP shares the workspace's volume, and its TEMP does not.
  const base = realpathSync.native(mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'agenv-launchers-cli-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, 'home');
  const desktop = path.join(home, 'Desktop');
  const dataRoot = path.join(base, 'profile');
  for (const dir of [desktop, dataRoot]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify({ files: [], dirs: [] }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, AGENV_STATE_ROOT: path.join(base, 'state') };
  for (const k of ['AGENV_DATA_ROOT', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME']) delete env[k];
  const load = async (...args) => {
    const r = await run({ executable: process.execPath, args: [bin, 'load', '--data-root', dataRoot, ...args, '--json'], env, timeoutMs: 120_000 });
    return { exit: r.exit, json: JSON.parse(r.stdout.text) };
  };
  const shipped = JSON.parse(readFileSync(path.join(app, 'manifest.json'), 'utf8')).desktopLaunchers.filter((pair) => !pair.tool).map(own);
  const preview = await load();
  const placing = preview.json.plan.actions.filter((a) => a.adapterId === 'desktop-launchers');
  const at = (a, f) => a.target === path.join(desktop, path.basename(f)) || a.target.startsWith(path.join(desktop, path.basename(f)) + ' ');
  assert.deepEqual(placing.map((a) => shipped.find((f) => at(a, f))).sort(), [...shipped].sort(), JSON.stringify(placing));
  if (windows && statSync(base).dev !== statSync(app).dev) {
    // A hardlink cannot cross volumes: the plan says so for each launcher and nothing runs.
    assert.deepEqual(placing.map((a) => a.blocked?.code), shipped.map(() => 'other-volume'));
    return;
  }
  assert.equal(preview.exit, 3);
  assert.deepEqual(readdirSync(desktop), []);
  const applied = await load('--approve', preview.json.plan.digest);
  assert.equal(applied.exit, 0, JSON.stringify(applied.json));
  for (const file of shipped) assertPlaced(app, desktop, file);
  const again = await load();
  assert.deepEqual([again.exit, again.json.status, again.json.plan.actions.length], [0, 'satisfied', 0]);
});

test('tool launchers follow the profile selection even when tools is omitted', async (t) => {
  const w = world(t);
  const { planDesktopLaunchers } = await launchers();
  const proxy = { windows: 'launchers/cli-proxy-api-start.cmd', posix: 'launchers/cli-proxy-api-start.command', tool: 'cli-proxy-api' };
  writeFileSync(path.join(w.product, 'manifest.json'), JSON.stringify({ desktopLaunchers: [...PAIRS, proxy] }));
  writeFileSync(path.join(w.product, own(proxy)), 'echo proxy');
  const planFor = (tools) => planDesktopLaunchers({ applicationRoot: w.product, home: w.home,
    profile: { tools }, platform: process.platform, env: process.env, receipts: () => [] });
  assert.equal((await planFor([{ id: 'node' }])).length, PAIRS.length);
  assert.equal((await planFor([])).length, PAIRS.length);
  assert.equal((await planFor(undefined)).length, PAIRS.length);
  assert.equal((await planFor([{ id: 'cli-proxy-api' }])).length, PAIRS.length + 1);
});

test('npm only relinks an existing standalone copy with the current launcher bytes', { skip: !windows }, async (t) => {
  const w = world(t);
  const { refreshDesktopLauncherLinks } = await launchers();
  const refresh = () => refreshDesktopLauncherLinks({ applicationRoot: w.product, home: w.home, platform: process.platform, env: process.env });
  assert.deepEqual(await refresh(), []);
  const source = path.join(w.product, PAIRS[0].windows);
  const desktop = path.join(w.desktop, ALPHA);
  writeFileSync(desktop, 'echo local edit');
  assert.deepEqual(await refresh(), []);
  assert.equal(readFileSync(desktop, 'utf8'), 'echo local edit');
  rmSync(desktop);
  const other = path.join(w.root, 'other-installed-launcher.cmd');
  writeFileSync(other, readFileSync(source));
  linkSync(other, desktop);
  assert.deepEqual(await refresh(), []);
  assert.equal(statSync(desktop, { bigint: true }).ino, statSync(other, { bigint: true }).ino);
  rmSync(other);
  assert.deepEqual(await refresh(), [desktop]);
  assertPlaced(w.product, w.desktop, PAIRS[0].windows);
  assert.deepEqual(await refresh(), []);
});

test('npm replaces an older released launcher with no local receipt and keeps edited neighbors', { skip: !windows }, async (t) => {
  const w = world(t);
  const { refreshDesktopLauncherLinks } = await launchers();
  const [alpha, beta] = PAIRS.map((pair) => pair.windows);
  const product = (rel) => path.join(w.product, rel);
  const desktop = (rel) => path.join(w.desktop, path.basename(rel));
  writeFileSync(product('manifest.json'), JSON.stringify({
    desktopLaunchers: PAIRS,
    desktopLauncherHistory: { [alpha]: [sha256('echo alpha from an npm release\n')] },
  }));
  writeFileSync(desktop(alpha), 'echo alpha from an npm release\n');
  writeFileSync(desktop(beta), 'echo alpha from an npm release\n');
  const refresh = () => refreshDesktopLauncherLinks({ applicationRoot: w.product, home: w.home,
    platform: process.platform, env: process.env });
  assert.deepEqual(await refresh(), [desktop(alpha)]);
  assertPlaced(w.product, w.desktop, alpha);
  assert.equal(readFileSync(desktop(beta), 'utf8'), 'echo alpha from an npm release\n');
  assert.deepEqual(await refresh(), []);
});
