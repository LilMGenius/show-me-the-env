import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authStatus } from '../adapters/vercel/adapter.mjs';

const cases = [
  ['live account', 0, 'founder', '', 'satisfied'],
  ['installation with no credentials', 1, '', '> Logged out.', 'needs-auth'],
  ['provider or transport failure', 1, 'untrusted response', '', 'failed'],
  ['empty response', 0, '', '', 'failed'],
];
for (const [name, exit, stdout, stderr, status] of cases) {
  test(name, async () => {
    const ctx = { platform: process.platform, env: process.env };
    const result = await authStatus(ctx, process.execPath, async (call) => {
      assert.deepEqual(call.args.slice(-2), ['whoami', '--no-color']);
      return { exit, stdout: { text: stdout }, stderr: { text: stderr } };
    });
    assert.equal(result.status, status);
    assert.ok(!JSON.stringify(result).includes('untrusted response'));
  });
}
