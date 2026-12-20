import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAgentAccounts } from '../src/profiles/accounts.mjs';

test('agent checks use fresh routes and return only native sign-in verdicts', async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agenv-agent-check-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const stub = path.join(home, 'cli.cjs');
  writeFileSync(stub, String.raw`
    const args = [require('node:path').basename(process.argv[1]), ...process.argv.slice(2)].join(' ');
    const ok = process.env.STATE === 'ok';
    if (args === 'login status') console.log(ok ? 'Logged in synthetic-detail' : 'Not logged in');
    else if (args === 'auth status --json') console.log(JSON.stringify({ loggedIn: ok, authMethod: 'synthetic-detail' }));
    else process.exit(2);
    process.exit(ok ? 0 : 1);
  `);
  const env = { PATH: 'old', CODEX_HOME: home, SystemRoot: process.env.SystemRoot ?? home,
    NODE_OPTIONS: '--require "' + stub.replaceAll('\\', '/') + '"', STATE: 'ok' };
  const registry = { get: (id) => ({ detect({ env }) {
    const installed = env.PATH.split(path.delimiter)[0] === home;
    return { id, installed, executable: installed, route: { realPath: process.execPath } };
  } }) };
  const m = { env, home, platform: process.platform, registry, freshPath: () => home };
  const ids = ['codex', 'claude-code'];
  assert.deepEqual(await checkAgentAccounts(ids, m), ids.map((provider) => ({ provider, verified: true, status: 'signed-in' })));
  env.STATE = 'out';
  assert.deepEqual(await checkAgentAccounts(ids, m), ids.map((provider) => ({ provider, verified: false, status: 'needs-auth' })));
  m.freshPath = () => null;
  assert.deepEqual(await checkAgentAccounts(['codex'], m), [{ provider: 'codex', verified: false, status: 'missing-cli' }]);
});

test('failed discovery stays unverified and unrelated adapters are never probed', async () => {
  const seen = [];
  const registry = { get: (id) => ({ detect() { seen.push(id); throw new Error('synthetic-detail'); } }) };
  const m = { env: {}, platform: process.platform, registry, freshPath: () => null };
  assert.deepEqual(await checkAgentAccounts(['gh', 'claude-code'], m), [{ provider: 'claude-code', verified: false, status: 'unverified' }]);
  assert.deepEqual(seen, ['claude-code']);
});
