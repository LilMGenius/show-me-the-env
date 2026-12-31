// A home to pack and a folder to restore into, driven through the CLI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const cli = fileURLToPath(new URL('../../bin/agenv.mjs', import.meta.url));

export function fixture(t) {
  const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'offline-transfer-'));
  // A Windows scanner can briefly hold a file after a transfer subprocess has exited.
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const home = path.join(temp, 'home');
  const source = path.join(home, 'Photos');
  const target = path.join(temp, 'target');
  const folder = path.join(temp, 'snapshot');
  fs.mkdirSync(source, { recursive: true });
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(source, 'notes.txt'), 'keep me');
  const env = { HOME: home, USERPROFILE: home, AGENV_STATE_ROOT: path.join(temp, 'state') };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  function run(code, ...args) {
    const result = spawnSync(process.execPath, [cli, 'machine', 'transfer', ...args, '--json'], {
      cwd: temp, env, encoding: 'utf8', windowsHide: true,
    });
    assert.equal(result.status, code, result.stderr + result.stdout);
    return JSON.parse(result.stdout || result.stderr);
  }
  return { temp, home, source, target, folder, run };
}
