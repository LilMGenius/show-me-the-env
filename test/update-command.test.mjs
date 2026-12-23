import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { main } from '../bin/agenv.mjs';

const profile = path.resolve('test/fixtures/profile');
const powerShell = spawnSync('pwsh', ['--version'], { windowsHide: true, encoding: 'utf8' });
test('update dispatches an audit and explicit apply to the selected maintenance scope', { skip: powerShell.error?.code === 'ENOENT' }, async () => {
  const argv = ['update', '--scope', 'Packages', '--data-root', profile, '--json'];
  const audit = await main(argv);
  assert.equal(audit.exitCode, 0, audit.text);
  assert.equal(JSON.parse(audit.text).mode, 'Audit');
  const apply = await main([...argv, '--apply']);
  assert.equal(apply.exitCode, 0, apply.text);
  assert.equal(JSON.parse(apply.text).mode, 'Apply');
  assert.equal(JSON.parse(apply.text).scope, 'Packages');
});

test('update requires apply before granting permission to stop holders', async () => {
  const outcome = await main(['update', '--stop-holders']);
  assert.equal(outcome.exitCode, 2);
  assert.match(outcome.text, /requires --apply/);
});

test('unknown update scope reports invalid input before running maintenance', { skip: powerShell.error?.code === 'ENOENT' }, async () => {
  const result = await main(['update', '--scope', 'not-a-scope', '--data-root', profile, '--json']);
  assert.equal(result.exitCode, 2, result.text);
  const body = JSON.parse(result.text);
  assert.equal(body.status, 'failed');
  assert.match(body.output, /Unknown update scope 'not-a-scope'/);
});
