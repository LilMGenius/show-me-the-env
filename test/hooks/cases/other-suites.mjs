// Cases whose proof is a suite of its own, because it needs real time, real processes or many files. Each runs here as well, so the
// catalogue counts it and one run covers every case.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { assert, REPO, test } from '../harness.mjs';

const HERE = 'test/hooks/';
const dispatcherSuites = readdirSync(join(REPO, HERE)).filter((f) => /^(?:dispatch-.*|outcomes)\.test\.mjs$/.test(f)).map((f) => HERE + f);

// [case, what it proves, its suites, how long they may take in ms]
const SUITES = [
  ['CASE-40', 'a changing bundle is retried without losing the last snapshot', [HERE + 'retention-race.test.mjs'], 20_000],
  ['CASE-41', 'the running watcher loads newer code after agenv upgrades', [HERE + 'watch-upgrade.test.mjs'], 30_000],
  ['CASE-43', 'removed roots come back before the watcher copies anything, the one replaced last first, while the cache keeps changing', [HERE + 'restore-window.test.mjs'], 60_000],
  ['CASE-46', 'an emptied root goes back from its spare with as many writes for the bundle of the incident as for a small one', [HERE + 'restore-scale.test.mjs'], 60_000],
  ['CASE-50', 'status --slow names a hook whose launcher start spends half its timeout, and runs no hook', [HERE + 'slow-hooks.test.mjs'], 120_000],
  ['CASE-47', 'the last of 45 roots an update empties at once is back within a few times one root restored alone', [HERE + 'restore-many.test.mjs'], 120_000],
  ['CASE-48', 'the first vacant root goes back before the scan has looked up every other root\'s bundle and spare', [HERE + 'restore-found.test.mjs'], 60_000],
  ['CASE-48', 'a root that changes while it is restored is taken back out and put back from its spare or by a copy', [HERE + 'restore-mismatch.test.mjs'], 60_000],
  ['CASE-49', 'placing a root of 1,500 entries reads its spare once against the entry list beside it, not the bundle too', [HERE + 'restore-place.test.mjs'], 120_000],
  ['CASE-49', 'install-watch waits for a first scan the watcher is still writing, and rolls back one that exits or stops', [HERE + 'watch-start.test.mjs'], 60_000],
  ['CASE-51', 'a retired version goes once no running process could still use it', [HERE + 'retired-roots.test.mjs'], 120_000],
  ['CASE-51', 'a session resumed after that reads its skills from the installed version', [HERE + 'resumed-session.test.mjs'], 600_000],
  ['CASE-53, CASE-54', 'one server runs the approved hooks of every event, a guard that fails refuses, a server that is killed is replaced within the call, and failed runs are counted', dispatcherSuites, 120_000],
  ['CASE-55', 'an agent that a session would take along is said to run inside it, and the watcher has one started outside when none runs', [HERE + 'signing-agent.test.mjs'], 120_000],
  ['CASE-56', 'a watcher whose command line Windows hides is known by the line it wrote after it started', ['test/hook-watch.test.mjs'], 60_000],
];

for (const [name, proves, suites, timeout] of SUITES) {
  test(name + ': ' + proves, () => {
    assert(suites !== dispatcherSuites || suites.length === 8, 'expected the eight dispatcher suites, found ' + suites.length);
    const result = spawnSync(process.execPath, ['--test', ...suites.map((file) => join(REPO, file))], { encoding: 'utf8', windowsHide: true, timeout });
    assert(result.status === 0, result.error?.message ?? result.stdout + result.stderr);
  });
}
