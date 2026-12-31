// What the watcher restores between repairs, what its log tells, and the folders of a host it leaves alone.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assert, read, REPO, test } from '../harness.mjs';
import { watchPass } from '../../../src/hooks/heal.mjs';
import { restoreStaleRoots } from '../../../src/hooks/stale.mjs';
import { assertNoReparsePoint, running, sandboxCodex, stageCodexCache, statusOf } from '../staging.mjs';

test('CASE-40: patch fills recorded empty and missing roots even without retained bundles', (sb) => {
  sb.install('shScript', 'case40patch', 'codex');
  const empty = stageCodexCache(sb, '1.0.0', { emptied: true });
  const missing = join(dirname(empty), '0.9.0');
  const installed = stageCodexCache(sb, '1.1.0');
  const untouched = join(dirname(empty), '0.8.0');
  mkdirSync(untouched);
  const sentinel = join(untouched, 'do-not-touch.txt');
  writeFileSync(sentinel, 'keep me');
  const { stateDir } = sandboxCodex(sb);
  mkdirSync(join(stateDir, 'retained'), { recursive: true });
  writeFileSync(join(stateDir, 'roots.json'), JSON.stringify(Object.fromEntries(
    [empty, missing, untouched].map((root) => [root, new Date().toISOString()]),
  )));

  const { out } = sb.run('patch', 'codex');
  assert(/emptied root\s+demo\/1\.0\.0/.test(out) && /missing root\s+demo\/0\.9\.0/.test(out), out);
  assert(/\brestored=2\b/.test(out) && out.split('after repair')[1]?.includes('healthy'), out);
  for (const root of [empty, missing]) {
    const entry = 'components/check/dist/cli.js';
    assert(read(join(root, entry)) === read(join(installed, entry)), 'the replacement script must arrive at ' + root);
    assertNoReparsePoint(root);
  }
  assert(read(sentinel) === 'keep me', 'a nonempty root must not be touched');
});

test('CASE-40: the periodic scan restores an emptied root without a cache notification', (sb) => {
  const host = sandboxCodex(sb);
  const old = stageCodexCache(sb, '1.0.0');
  watchPass(host, { starting: true, reap: false });
  const installed = stageCodexCache(sb, '1.1.0');
  for (const name of readdirSync(old)) rmSync(join(old, name), { recursive: true });

  watchPass(host, { starting: false, reap: false, changed: new Set() });
  const log = read(join(host.stateDir, 'root-watch.log'));
  assert(/event=recopied demo\/1\.0\.0 as a copy of 1\.1\.0/.test(log), log);
  const entry = 'components/check/dist/cli.js';
  assert(read(join(old, entry)) === read(join(installed, entry)), 'the copied script must match the installed one');
});

test('CASE-40: a resident repair restores the exact approved bundle after an upgrade', (sb) => {
  const result = spawnSync(process.execPath, [join(REPO, 'test/hooks/watch-probe.mjs'), sb.home], {
    encoding: 'utf8', windowsHide: true, timeout: 20_000,
  });
  assert(result.status === 0, result.error?.message ?? result.stdout + result.stderr);
});

// Codex keeps no record of a hook that failed, so after the watcher has put a root back nothing but
// its own log says a session's hooks failed in between (CASE-46).
test('CASE-46: status lists the roots the watcher found vacant in the last 24 hours, and what a hook run from one exited with', (sb) => {
  sb.install('shScript', 'demo', 'codex');
  const stamp = (ago) => new Date(Date.now() - ago).toISOString().replace(/\.\d+Z$/, '');
  const hour = 3600000;
  mkdirSync(join(sb.home, '.codex/agenv-hooks'), { recursive: true });
  writeFileSync(join(sb.home, '.codex/agenv-hooks/root-watch.log'), [
    stamp(25 * hour) + '\tpid=7\tevent=restored original plugin bundle omo/5.1.100 (sisyphuslabs), 9000 ms after this scan found it gone',
    stamp(2 * hour) + '\tpid=7\tstate=watching',
    stamp(hour + 19000) + '\tpid=7\tevent=bundle still changing; will retry preservation on the next scan: C:/cache/sisyphuslabs/omo/5.1.107',
    stamp(hour) + '\tpid=7\tevent=restored original plugin bundle omo/5.1.107 (sisyphuslabs), 18144 ms after this scan found it gone',
    stamp(hour - 9000) + '\tpid=7\tevent=restored original plugin bundle omo/5.1.106 (sisyphuslabs), 28481 ms after this scan found it gone, by a copy of its bundle',
    stamp(hour - 10000) + '\tpid=7\tevent=restored removed root agenv/0.1.0 as a copy of 0.2.0 for the sessions still running from it (show-me-the-env), 376397 ms after this scan found it gone',
    stamp(hour - 20000) + '\tpid=7\tevent=recopied demo/1.0.0 as a copy of 1.1.0 for the sessions still running from it (test)',
    // A restore thread's line lands once the thread has checked every root it took, here ten minutes after the root was found gone;
    // its stages date it from when the scan found the root (CASE-48).
    stamp(hour - 30000) + '\tpid=7\tevent=restored original plugin bundle agenv/0.126.3 (show-me-the-env), 9900 ms after this scan found it gone, from its spare; found '
      + new Date(Date.now() - hour - 600000).toISOString() + ', started +9420 ms, placed +9900 ms, confirmed +26100 ms',
    // A line also says when the check before placing ended, so placed minus started splits into checking and moving (CASE-49).
    stamp(hour - 40000) + '\tpid=7\tevent=restored original plugin bundle agenv/0.109.0 (show-me-the-env), 7953 ms after this scan found it gone, from its spare; found '
      + new Date(Date.now() - hour - 600000).toISOString() + ', started +1859 ms, checked +7610 ms, placed +7953 ms, confirmed +8589 ms',
  ].join('\n') + '\n');
  const out = statusOf(sb, 'codex');
  assert(/omo\/5\.1\.107 \(sisyphuslabs\)\s+found gone \d{4}-\d\d-\d\d \d\d:\d\d:\d\d.*, back 18\.1 s later/.test(out), 'status must list the vacancy of omo 5.1.107, got:\n' + out);
  assert(/agenv\/0\.1\.0 \(show-me-the-env\)\s+found gone .*, back 376\.4 s later/.test(out), 'a root restored as a copy was vacant too, got:\n' + out);
  assert(/omo\/5\.1\.106 \(sisyphuslabs\)\s+found gone .*, back 28\.5 s later, by a copy of its bundle/.test(out), 'status says a restore had no spare to take, got:\n' + out);
  const found = new Date(Date.now() - hour - 600000);
  const two = (n) => String(n).padStart(2, '0');
  const minute = found.getFullYear() + '-' + two(found.getMonth() + 1) + '-' + two(found.getDate()) + ' ' + two(found.getHours()) + ':' + two(found.getMinutes());
  assert(new RegExp('agenv/0\\.126\\.3 \\(show-me-the-env\\)\\s+found gone ' + minute + ':\\d\\d .*, back 9\\.9 s later, from its spare; its restore started after 9\\.4 s and was checked after 26\\.1 s').test(out),
    'status dates a vacancy from when the scan found the root gone, and says when its restore started and was checked, got:\n' + out);
  assert(/agenv\/0\.109\.0 \(show-me-the-env\)\s+found gone .*, back 8\.0 s later, from its spare; its restore started after 1\.9 s, began placing after 7\.6 s and was checked after 8\.6 s/.test(out),
    'status says when the check before placing ended, got:\n' + out);
  assert(!out.includes('5.1.100'), 'a vacancy older than 24 hours is left out, got:\n' + out);
  assert(!/demo\/1\.0\.0 \(test\)\s+found gone/.test(out), 'a recopy of a root that was never vacant is no vacancy, got:\n' + out);
  assert(/-196608/.test(out) && /node exits 1/.test(out) && /pwsh 7 exits 64/.test(out),
    'status must say what a hook run from a vacant root exits with, got:\n' + out);
});

// A host that swaps in a new version renames the old one to <version>.backup-<ms>
// first and deletes it once the new one is in (CASE-45).
test('CASE-45: a host\'s temporary backup of a version is never recorded, restored or used as the install', (sb) => {
  const host = sandboxCodex(sb);
  const day = 86400000;
  const now = Date.now();
  const hostRunning = { ...running(now - day) };
  const latest = stageCodexCache(sb, 'latest');
  restoreStaleRoots(host, { now, ...hostRunning });
  const backup = latest + '.backup-1796837804176';
  renameSync(latest, backup);
  restoreStaleRoots(host, { now, ...hostRunning });
  assert(!existsSync(latest), 'the version the host is swapping out must not be refilled from its own backup');
  stageCodexCache(sb, 'latest');
  restoreStaleRoots(host, { now, ...hostRunning });
  rmSync(backup, { recursive: true, force: true });
  restoreStaleRoots(host, { now, ...hostRunning });
  assert(!existsSync(backup), 'a backup the host deleted must stay deleted');
  const records = ['roots.json', 'retired-roots.json'].map((f) => join(host.stateDir, f)).filter((f) => existsSync(f)).map((f) => read(f)).join('');
  assert(!records.includes('.backup-'), 'no record may name a host backup: ' + records);

  // A record an earlier release wrote for one is dropped, not restored.
  writeFileSync(join(host.stateDir, 'retired-roots.json'), JSON.stringify({ [backup.replace(/\\/g, '/')]:
    { seenAt: new Date(now - day).toISOString(), retiredAt: new Date(now - day).toISOString(), shadowed: true } }));
  restoreStaleRoots(host, { now, ...hostRunning });
  assert(!existsSync(backup), 'an earlier record of a host backup must not bring it back');
  assert(!read(join(host.stateDir, 'retired-roots.json')).includes('.backup-'), 'the earlier record is forgotten');

  // A copy an earlier release restored there is taken away; a backup the host still holds is left to the host.
  cpSync(latest, backup, { recursive: true });
  writeFileSync(join(backup, '.agenv-restored'), 'latest\n');
  const held = latest + '.backup-1796837809999';
  cpSync(latest, held, { recursive: true });
  restoreStaleRoots(host, { now, ...hostRunning });
  assert(!existsSync(backup), 'a copy agenv restored at a host backup must be removed');
  assert(existsSync(join(held, '.codex-plugin/plugin.json')), 'a backup the host made itself is the host\'s to delete');
  assert(existsSync(join(latest, '.codex-plugin/plugin.json')), 'the install stays whole');
});
