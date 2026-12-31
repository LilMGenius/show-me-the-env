// A plugin version an upgrade removed or emptied, restored for the sessions still running from it.
import { existsSync, lstatSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assert, read, test } from '../harness.mjs';
import { restoreStaleRoots } from '../../../src/hooks/stale.mjs';
import { compareVersions } from '../../../src/hooks/versions.mjs';
import { assertNoReparsePoint, healthy, replayHook, runFrom, running, sandboxCodex, stageCodexCache, stageEngine, statusOf } from '../staging.mjs';

test('CASE-35: a version directory a live session still runs from is restored from the installed one', (sb) => {
  sb.install('shScript', 'case35', 'codex');
  sb.run('heal', 'codex');
  const whole = stageCodexCache(sb, '0.9.0');
  const stale = stageCodexCache(sb, '1.0.0', { emptied: true });
  const installed = stageCodexCache(sb, '1.1.0');
  assert(runFrom(stale).status !== 0, 'the emptied root should fail before the repair');

  // The hot path, since the upgrade moved nothing the per-prompt guard watches.
  const { out } = sb.run('heal', 'codex', '--changed-only');
  const after = runFrom(stale);
  assert(after.status === 0 && after.stdout.includes('ran 1.1.0'),
    'the session\'s hook should run the installed version, got ' + after.status + ': ' + after.stderr);
  assert(out.includes('demo/1.0.0'), 'the repair should be reported, got: ' + out);
  assertNoReparsePoint(stale);
  assert(!lstatSync(join(whole, 'components')).isSymbolicLink(), 'a version left whole must stay untouched');
  assert(!sb.run('heal', 'codex', '--changed-only').out.includes('demo/1.0.0'), 'a restored root needs no second repair');

  // The next upgrade removes the version the links point at.
  rmSync(installed, { recursive: true, force: true });
  stageCodexCache(sb, '1.2.0');
  sb.run('heal', 'codex', '--changed-only');
  assert(runFrom(stale).stdout.includes('ran 1.2.0'), 'the copy should follow the newly installed version');
});

for (const host of ['codex', 'claude']) {
  test('CASE-36: a ' + host + ' root an upgrade removed whole is restored by heal and patch', (sb) => {
    sb.install('shScript', 'case36', host);
    const hostArgs = host === 'codex' ? ['codex'] : [];
    const old = stageEngine(sb, host, '1.0.0');
    sb.runAt(old, 'heal', ...hostArgs, '--announce');

    // The upgrade: the next version installed, the loaded one removed whole.
    const installed = stageEngine(sb, host, '1.1.0');
    rmSync(old, { recursive: true, force: true });

    const status = sb.runAt(installed, 'status', host).out;
    assert(!status.includes('healthy') && status.includes('1.0.0'),
      'status must name the missing root and not call the host healthy, got:\n' + status);

    const healed = sb.runAt(installed, 'heal', ...hostArgs, '--changed-only').out;
    assert(healed.includes('1.0.0'), 'the restore should be reported, got: ' + healed);
    for (const args of [['--changed-only'], ['--announce']]) {
      const r = replayHook(sb, old, 'heal', ...hostArgs, ...args);
      assert(r.status === 0, 'the session\'s hook should run the installed version, got '
        + r.status + ': ' + r.stdout + r.stderr);
    }
    assertNoReparsePoint(old);

    // The host's cleanup removes it again; a person's patch puts it back.
    rmSync(old, { recursive: true, force: true });
    assert(existsSync(join(installed, 'src/hooks/heal.mjs')), 'removing a restored root must not follow its links');
    const patched = sb.runAt(installed, 'patch', host).out;
    assert(/missing root.*1\.0\.0/.test(patched) && /restored.*1\.0\.0/.test(patched),
      'patch must name the missing root and its restore, got:\n' + patched);
    assert(patched.split('after repair')[1]?.includes('healthy'), 'and be healthy after repair:\n' + patched);
    assert(replayHook(sb, old, 'heal', ...hostArgs, '--changed-only').status === 0, 'patch should restore it too');
  });
}

test('CASE-36: a SessionStart restores both hosts after successive agenv upgrades without rolling back their pointers', (sb) => {
  const install = (host, version) => stageEngine(sb, host, version);
  const hosts = ['claude', 'codex'];
  // Keep host enumeration inside the sandbox even on a real SessionStart.
  sb.install('shScript', 'case36agenv', 'codex');
  const original = Object.fromEntries(hosts.map((host) => [host, install(host, '1.0.0')]));
  sb.runAt(original.codex, 'heal', 'codex', '--announce');
  let current = original;
  for (const version of ['1.1.0', '1.2.0']) {
    for (const root of new Set([...Object.values(original), ...Object.values(current)])) {
      rmSync(root, { recursive: true, force: true });
    }
    current = Object.fromEntries(hosts.map((host) => [host, install(host, version)]));
    assert(replayHook(sb, original.codex, 'heal', 'codex').status !== 0, 'host cleanup should break the old hook before repair');
    sb.runAt(current.codex, 'heal', 'codex', '--announce');
    for (const host of hosts) {
      assert(existsSync(join(original[host], 'hook-dispatch/run-hook.cmd')), host + ' root must be restored by SessionStart');
      assertNoReparsePoint(original[host]);
      const args = host === 'codex' ? ['codex'] : [];
      assert(replayHook(sb, original[host], 'heal', ...args, '--announce').status === 0, 'the old session must work again');
      const pointer = read(join(sb.home, '.' + host, 'agenv-hooks/root')).trim();
      assert(pointer === current[host].replace(/\\/g, '/'), host + ' pointer must name the real install, got ' + pointer);
    }
  }
});

test('CASE-36: another plugin\'s version directory removed whole is restored', (sb) => {
  sb.install('shScript', 'case36b', 'codex');
  const old = stageCodexCache(sb, '1.0.0');
  sb.run('heal', 'codex');
  // The upgrade: the next version installed, the loaded one removed whole.
  stageCodexCache(sb, '1.1.0');
  rmSync(old, { recursive: true, force: true });
  assert(runFrom(old).status !== 0, 'the removed root should fail before the repair');
  const status = sb.run('status', 'codex').out;
  assert(!status.includes('healthy') && status.includes('demo') && status.includes('1.0.0'),
    'status must name the missing version and not say healthy, got:\n' + status);
  sb.run('heal', 'codex', '--changed-only');
  const after = runFrom(old);
  assert(after.status === 0 && after.stdout.includes('ran 1.1.0'), 'the hook should run the installed version, got ' + after.stderr);
  assertNoReparsePoint(old);
});

test('CASE-36: an aged legacy record with no host process restores nothing', (sb) => {
  const installed = stageEngine(sb, 'codex', '1.1.0');
  const gone = join(dirname(installed), '1.0.0').replace(/\\/g, '/');
  mkdirSync(join(sb.home, '.codex/agenv-hooks'), { recursive: true });
  writeFileSync(join(sb.home, '.codex/agenv-hooks/roots.json'),
    JSON.stringify({ [gone]: new Date(Date.now() - 8 * 86400000).toISOString() }));
  restoreStaleRoots(sandboxCodex(sb), { ...running(Infinity) });
  assert(!existsSync(gone), 'an aged record with no possible holder must not be restored');
});

test('CASE-36: a long-idle session keeps its root across another install and newer sessions do not pin it', (sb) => {
  const host = sandboxCodex(sb);
  const now = Date.now();
  const day = 86400000;
  const sessionStart = now - 10 * day;
  const beforeUpgrade = now - 9 * day;
  const firstUpgrade = now - 8 * day;
  const original = stageCodexCache(sb, '1.0.0');
  restoreStaleRoots(host, { now: beforeUpgrade, ...running(sessionStart) });
  let installed = stageCodexCache(sb, '1.1.0');
  rmSync(original, { recursive: true, force: true });
  restoreStaleRoots(host, { now: firstUpgrade, ...running(sessionStart) });
  assert(runFrom(original).stdout.includes('ran 1.1.0'), 'the first pass must restore the loaded root');

  for (const dir of [original, installed]) rmSync(dir, { recursive: true, force: true });
  installed = stageCodexCache(sb, '1.2.0');
  // A still-running older release can prune its timestamp file. It does
  // not own the retirement record written by a newer observer.
  writeFileSync(join(host.stateDir, 'roots.json'), '{}');
  restoreStaleRoots(host, { now, ...running(sessionStart) });
  assert(runFrom(original).stdout.includes('ran 1.2.0'), 'the record must survive past a week while a session can still use it');
  restoreStaleRoots(host, { now, ...running(-Infinity) });
  assert(existsSync(original), 'an unavailable process table must not delete a root');
  restoreStaleRoots(host, { now, ...running(firstUpgrade + day) });
  assert(!existsSync(original), 'a session that started after retirement cannot pin the original root');
  assert(existsSync(installed), 'retiring the copy must leave the real install whole');
});

test('CASE-36: versions rank the way Codex ranks them when it picks the one to load', () => {
  const above = [['1.0.109', '1.0.89'], ['5.1.90', '5.1.9'], ['1.0.0', '1.0.0-beta'],
    ['1.0.0-beta.11', '1.0.0-beta.2'], ['0.2.48+codex.2', '0.2.48'], ['0722921e', '0722921d']];
  for (const [high, low] of above) {
    assert(compareVersions(high, low) > 0 && compareVersions(low, high) < 0, high + ' should rank above ' + low);
  }
  assert(compareVersions('1.2.3', '1.2.3') === 0, 'a version ranks equal to itself');
});

// Measured 2026-12-05: show-me-the-env moved from 1.18.0 to 0.96.6, Codex
// removed 1.18.0, and every session still running from it failed its hooks,
// because a root above the installed version was never restored. A junction
// put there by hand made Codex fail the hook with "plugin root is not a
// directory", so the restore is a real directory: a whole copy of the
// installed version, manifest included, since Codex loads the highest version.
test('CASE-36: a recorded root above the installed version is restored as a real copy', (sb) => {
  sb.install('shScript', 'case36down', 'codex');
  const newer = stageCodexCache(sb, '1.0.109');
  sb.run('heal', 'codex');
  // The catalogue moves the plugin back: 1.0.89 installed, 1.0.109 removed whole.
  rmSync(newer, { recursive: true, force: true });
  const installed = stageCodexCache(sb, '1.0.89');
  sb.run('heal', 'codex', '--changed-only');
  const isRealCopy = () => {
    assertNoReparsePoint(newer);
    return existsSync(join(newer, '.codex-plugin/plugin.json'));
  };
  assert(existsSync(newer) && isRealCopy(), 'the root above the install must come back as a real directory holding a copy and its manifest');
  assert(runFrom(newer).stdout.includes('ran 1.0.89'), 'the session\'s hook should run the installed version');
  healthy(sb, 'codex');

  // A junction made in its place by hand is replaced by a real copy.
  rmSync(newer, { recursive: true, force: true });
  symlinkSync(installed, newer, 'junction');
  sb.run('heal', 'codex', '--changed-only');
  assert(isRealCopy(), 'a junction root must be replaced by a real directory');

  // The next install refreshes the copy.
  rmSync(installed, { recursive: true, force: true });
  const next = stageCodexCache(sb, '1.0.90');
  sb.run('heal', 'codex', '--changed-only');
  assert(runFrom(newer).stdout.includes('ran 1.0.90'), 'the copy should follow the newly installed version');

  // A restored root that Codex can still select might be loaded by even a
  // newer process. It only lapses once there are no possible users at all.
  const now = Date.now() + 8 * 86400000;
  restoreStaleRoots(sandboxCodex(sb), { now, ...running(now - 60_000) });
  assert(existsSync(newer), 'a newer Codex process might have loaded the alias');
  restoreStaleRoots(sandboxCodex(sb), { now, ...running(Infinity) });
  assert(!existsSync(newer), 'a copy whose record lapsed must be removed');
  assert(existsSync(join(next, 'components/check/dist/cli.js')), 'removing it must leave the install whole');
});

// Measured 2026-12-02: openai-curated-remote moved visualize back from 1.0.109
// to 1.0.89. Every heal restored 1.0.109 as links, Codex loaded it as the
// highest version, found no plugin.json, and its next startup sync removed it.
test('CASE-36: a links-only root above the installed version that no record names is taken away', (sb) => {
  sb.install('shScript', 'case36shadow', 'codex');
  const installed = stageCodexCache(sb, '1.0.89');
  sb.run('heal', 'codex');
  const newer = join(dirname(installed), '1.0.109');
  mkdirSync(newer);
  symlinkSync(join(installed, 'components'), join(newer, 'components'), 'junction');
  const status = statusOf(sb, 'codex');
  assert(/shadowing root\s+demo\/1\.0\.109/.test(status) && !status.includes('healthy'),
    'status must name the root Codex loads in place of the install, got:\n' + status);
  sb.run('heal', 'codex', '--changed-only');
  assert(!existsSync(newer), 'heal must remove the restored root that shadows the install');
  assert(existsSync(join(installed, 'components/check/dist/cli.js')), 'removing it must not follow its links');
  healthy(sb, 'codex');
});
