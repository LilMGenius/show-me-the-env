import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const checkout = fileURLToPath(new URL('../', import.meta.url));
const windows = process.platform === 'win32';
const shell = windows ? process.env.ComSpec : '/bin/sh';
const run = (command, cwd, env) => spawnSync(shell, windows ? ['/d', '/c', command] : ['-c', command], { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 30_000 });

test('the documented checkout link exposes agenv by name in a new shell outside the checkout', (t) => {
  const route = readFileSync(path.join(checkout, 'references/install.md'), 'utf8').match(/^4\. \*\*From a checkout[^\n]+/m)?.[0];
  const link = route?.match(/`(npm link --ignore-scripts)`/)?.[1];
  assert.ok(link, 'checkout route must name the command that registers the existing npm bin');

  const prefix = mkdtempSync(path.join(os.tmpdir(), 'agenv-checkout-'));
  t.after(() => rmSync(prefix, { recursive: true, force: true }));
  const bin = windows ? prefix : path.join(prefix, 'bin');
  const node = path.dirname(process.execPath);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(path|npm_config_.*)$/i.test(key)));
  const system = windows ? [path.join(process.env.SystemRoot, 'System32')] : ['/usr/bin', '/bin'];
  Object.assign(env, {
    PATH: [bin, node, ...system].join(path.delimiter),
    npm_config_prefix: prefix,
    npm_config_offline: 'true',
    npm_config_userconfig: path.join(prefix, 'npmrc'),
    npm_config_globalconfig: path.join(prefix, 'global-npmrc'),
  });
  const missing = run('agenv --help', prefix, env);
  assert.ifError(missing.error);
  assert.equal(missing.status, windows ? 1 : 127, missing.stdout);
  const linked = run(link, checkout, env);
  assert.ifError(linked.error);
  assert.equal(linked.status, 0, linked.stderr);
  const help = run('agenv --help', prefix, env);
  assert.ifError(help.error);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /Usage:\s+agenv/i);
});
