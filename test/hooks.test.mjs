// The hook repair case suite (test/hooks/run.mjs) inside the repository's own test run. It drives
// the real CLI against synthetic plugins in sandboxes with a private home, and it fails when a
// documented CASE has no test or a waiver has gone stale, so one exit code carries all of that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const suite = fileURLToPath(new URL('./hooks/run.mjs', import.meta.url));

// Ends a suite that hangs, never one that is slow: every case holds its own limit, and on a PC kept full by other test runs the
// 106 cases took 1,067 s (2026-12-28).
const SUITE_LIMIT_MS = 1_800_000;

test('every documented hook repair CASE has a passing test', { skip: process.platform !== 'win32' && 'hook repair runs its suite on Windows only', timeout: SUITE_LIMIT_MS + 20_000 }, () => {
  const r = spawnSync(process.execPath, [suite], { encoding: 'utf8', windowsHide: true, timeout: SUITE_LIMIT_MS });
  assert.equal(r.status, 0, r.stdout.split('\n').filter((l) => /FAIL|UNCOVERED|STALE|failed/.test(l)).join('\n') + r.stderr);
  assert.match(r.stdout, /coverage (\d+)\/\1 testable CASEs \(100%\)/);
});
