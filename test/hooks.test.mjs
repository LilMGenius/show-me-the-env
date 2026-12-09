// The hook repair case suite (test/hooks/run.mjs) inside the repository's own test run. It drives
// the real CLI against synthetic plugins in sandboxes with a private home, and it fails when a
// documented CASE has no test or a waiver has gone stale, so one exit code carries all of that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const suite = fileURLToPath(new URL('./hooks/run.mjs', import.meta.url));

test('every documented hook repair CASE has a passing test', { skip: process.platform !== 'win32' && 'hook repair runs its suite on Windows only', timeout: 300_000 }, () => {
  const r = spawnSync(process.execPath, [suite], { encoding: 'utf8', windowsHide: true, timeout: 280_000 });
  assert.equal(r.status, 0, r.stdout.split('\n').filter((l) => /FAIL|UNCOVERED|STALE|failed/.test(l)).join('\n') + r.stderr);
  assert.match(r.stdout, /coverage (\d+)\/\1 testable CASEs \(100%\)/);
});
