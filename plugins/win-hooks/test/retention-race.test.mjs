import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { watchPass } from '../src/heal.mjs';
import { retainedBundle } from '../src/retention.mjs';

for (const collisions of [1, 2]) {
  test(collisions === 1 ? 'retains the settled bundle in the same scan'
    : 'preserves the previous snapshot and retries on a scan without a new event', (t) => {
    const home = fs.mkdtempSync(join(tmpdir(), 'win-hooks-retention-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const host = { label: 'Codex', loadsHighestVersion: true, manifestDir: '.codex-plugin',
      cacheDir: join(home, 'cache'), stateDir: join(home, 'state') };
    const root = join(host.cacheDir, 'test', 'example', '1.0.0');
    const manifest = join(root, host.manifestDir);
    const source = join(root, 'hooks.json');
    fs.mkdirSync(manifest, { recursive: true });
    fs.writeFileSync(join(manifest, 'plugin.json'), '{"name":"example","hooks":"./hooks.json"}');
    const hooks = (bytes) => JSON.stringify({ hooks: { SessionStart: [] }, fixture: bytes });
    fs.writeFileSync(source, hooks('original'));
    watchPass(host, { starting: true, reap: false });
    const previous = retainedBundle(host, root);
    const saved = () => fs.readFileSync(join(retainedBundle(host, root), 'hooks.json'), 'utf8');
    assert.equal(saved(), hooks('original'));

    fs.writeFileSync(source, hooks('updating'));
    const copyFileSync = fs.copyFileSync;
    let updates = 0;
    // Copy the real bytes, then make the updater win deterministically before
    // the watcher can stat the source again. No timing or file-size bets.
    fs.copyFileSync = (from, to, flags) => {
      copyFileSync(from, to, flags);
      if (from === source && updates < collisions) fs.writeFileSync(source, hooks('settled'.repeat(++updates)));
    };
    syncBuiltinESMExports();
    t.after(() => { fs.copyFileSync = copyFileSync; syncBuiltinESMExports(); });
    const result = watchPass(host, { reap: false, changed: new Set([root.replaceAll('\\', '/').toLowerCase()]) });
    if (collisions === 2) {
      assert.equal(retainedBundle(host, root), previous, 'do not publish a partial replacement');
      assert.match(fs.readFileSync(join(host.stateDir, 'root-watch.log'), 'utf8'), /retry.*next scan/i);
      watchPass(host, { reap: false, changed: result.retry });
    }
    assert.equal(saved(), hooks('settled'.repeat(collisions)));
  });
}
