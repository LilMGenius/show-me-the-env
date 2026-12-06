import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WATCHER_VERSIONS } from './fixtures.mjs';

const plugin = fileURLToPath(new URL('../', import.meta.url));

function copyPlugin(target) {
  for (const part of ['bin', 'hooks', 'src']) cpSync(join(plugin, part), join(target, part), { recursive: true });
}

test('a running watcher switches to newer agenv code without being reinstalled', { timeout: 25_000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'win-hooks-upgrade-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const staged = join(home, 'scheduled copy');
  const install = join(home, 'global package');
  const [baseline, ...upgrades] = WATCHER_VERSIONS;
  copyPlugin(staged);
  writeFileSync(join(staged, 'watch-install.json'), JSON.stringify({ version: baseline, source: install }));

  const publish = (version) => {
    const pending = join(home, 'pending');
    const payload = join(pending, 'plugins', 'win-hooks');
    copyPlugin(payload);
    writeFileSync(join(pending, 'package.json'), JSON.stringify({ name: 'show-me-the-env', version }));
    appendFileSync(join(payload, 'src', 'heal.mjs'), `
const scan = watchPass;
watchPass = (host, options) => {
  const result = scan(host, options);
  if (options.starting) console.log(JSON.stringify({ pid: process.pid, version: ${JSON.stringify(version)} }));
  return result;
};
`);
    rmSync(install, { recursive: true, force: true });
    renameSync(pending, install);
  };
  publish(baseline);
  mkdirSync(join(home, '.codex/plugins/cache'), { recursive: true });
  const child = spawn(process.execPath, [join(staged, 'bin', 'win-hooks.mjs'), 'watch', 'codex'], {
    env: { ...process.env, HOME: home, USERPROFILE: home, PATH: '' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const closed = once(child, 'close');
  const output = createInterface({ input: child.stdout });
  let errors = '';
  child.stderr.on('data', (chunk) => { errors += chunk; });
  async function readLine(signal) {
    return Promise.race([once(output, 'line', { signal }).then(([line]) => line), closed.then(() => null)]);
  }
  try {
    assert.match(await readLine(AbortSignal.timeout(6_000)), /watching Codex plugin roots/);
    for (const version of upgrades) {
      const signal = AbortSignal.timeout(8_000);
      // Subscribe before publishing; the staged copy keeps the same PID.
      let line = readLine(signal);
      publish(version);
      try {
        let receipt;
        for (let next; (next = await line) !== null; line = readLine(signal)) {
          if (!next.startsWith('{')) continue;
          receipt = JSON.parse(next);
          break;
        }
        assert.deepEqual(receipt, { pid: child.pid, version });
      } catch (error) {
        throw new Error('the same task did not scan with agenv ' + version + '; stderr: ' + errors, { cause: error });
      }
    }
  } finally {
    child.kill();
    await closed;
  }
});
