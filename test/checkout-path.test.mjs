import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const win = process.platform === 'win32';
const shell = win ? process.env.ComSpec : '/bin/sh';
const run = (command, options) => spawnSync(shell, [...(win ? ['/d', '/s', '/c'] : ['-c']), command], {
  ...options, encoding: 'utf8', timeout: 30_000, windowsVerbatimArguments: win,
});

function isolatedShell(t) {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'agenv checkout path-'));
  t.after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const prefix = path.join(temp, 'prefix');
  const bin = win ? prefix : path.join(prefix, 'bin');
  const isolated = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path'));
  return {
    temp, prefix,
    run: (command, env = {}) => run(command, { cwd: temp, env: {
      ...isolated, ...env, PATH: [bin, path.dirname(process.execPath)].join(path.delimiter),
    } }),
  };
}

test('an unlinked checkout can supply the engine from outside the checkout', (t) => {
  const session = isolatedShell(t);
  const help = session.run(win ? 'node "%CHECKOUT_ENTRY%" --help' : 'node "$CHECKOUT_ENTRY" --help', {
    CHECKOUT_ENTRY: path.join(root, 'bin', 'agenv.mjs'),
  });
  assert.equal(help.status, 0, help.error?.message ?? help.stdout + help.stderr);
  assert.match(help.stdout, /^Usage: agenv <command>/m);
});

test('the checkout install links the real agenv command in a fresh shell', (t) => {
  const { temp, prefix, run: runIsolated } = isolatedShell(t);
  assert.equal(runIsolated('agenv --help').status, win ? 1 : 127, 'no other agenv command on the test PATH');

  const link = run('npm link --ignore-scripts', { cwd: root, env: {
    ...process.env, npm_config_prefix: prefix, npm_config_cache: path.join(temp, 'cache'),
    npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false',
  } });
  assert.equal(link.status, 0, link.error?.message ?? link.stdout + link.stderr);
  const linked = runIsolated('agenv --help');
  assert.equal(linked.status, 0, linked.error?.message ?? linked.stdout + linked.stderr);
  assert.match(linked.stdout, /^Usage: agenv <command>/m);
});
