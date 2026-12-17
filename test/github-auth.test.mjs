import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authStatus } from '../adapters/gh/adapter.mjs';

const cases = [
  ['working account', 0, 'Founder-1', '', false, 'satisfied'],
  ['missing credential', 4, '', 'To get started with GitHub CLI, please run: gh auth login', false, 'needs-auth'],
  ['rejected credential', 1, '', 'gh: Bad credentials (HTTP 401)', false, 'needs-auth'],
  ['network error', 1, '', 'connection refused', false, 'failed'],
  ['forbidden resource', 1, '', 'gh: Forbidden (HTTP 403)', false, 'failed'],
  ['unreadable response', 0, 'Founder', '', true, 'failed'],
  ['unexpected output', 0, 'untrusted response', '', false, 'failed'],
];

for (const [name, exit, stdout, stderr, truncated, status] of cases) {
  test(name, async () => {
    const ctx = { platform: process.platform, env: process.env };
    const result = await authStatus(ctx, process.execPath, async ({ args, env }) => {
      assert.deepEqual(args.slice(-6), ['api', '--hostname', 'github.com', 'user', '--jq', '.login']);
      assert.equal(env.GH_PROMPT_DISABLED, '1');
      return { exit, stdout: { text: stdout, truncated }, stderr: { text: stderr } };
    });
    assert.equal(result.status, status);
    assert.doesNotMatch(JSON.stringify(result), /untrusted response|Founder/);
    if (status === 'needs-auth') assert.match(result.recovery, /gh auth login --hostname github.com --web/);
  });
}
