import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { watchPass } from '../../src/hooks/heal.mjs';
import { fillEmptyRoot } from '../../src/hooks/root-placement.mjs';
import { retainedBundle } from '../../src/hooks/retention.mjs';

test('an interrupted restore leaves a held root eligible for the next scan', (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'agenv-hooks-restore-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'held');
  fs.mkdirSync(root);
  const inode = fs.statSync(root, { bigint: true }).ino;
  const populate = (target) => {
    fs.mkdirSync(join(target, 'hooks'));
    fs.writeFileSync(join(target, 'hooks', 'hooks.json'), 'hooks');
    fs.writeFileSync(join(target, 'plugin.json'), 'manifest');
  };
  assert.throws(() => fillEmptyRoot(root, (target) => {
    populate(target);
    throw Object.assign(new Error('source busy'), { code: 'EBUSY' });
  }), /source busy/);
  assert.deepEqual(fs.readdirSync(root), [], 'staging must not strand a partial root');

  const linkSync = fs.linkSync;
  try {
    let installing = false;
    fs.linkSync = (source, target) => {
      if (target === join(root, 'plugin.json')) {
        if (!installing) throw Object.assign(new Error('destination busy'), { code: 'EBUSY' });
        fs.writeFileSync(target, 'new install');
      }
      linkSync(source, target);
    };
    syncBuiltinESMExports();
    assert.throws(() => fillEmptyRoot(root, populate), /destination busy/);
    assert.deepEqual(fs.readdirSync(root), [], 'rollback removes the published entries');
    installing = true;
    assert.throws(() => fillEmptyRoot(root, populate), { code: 'EEXIST' });
    assert.deepEqual(fs.readdirSync(root), ['plugin.json'], 'rollback keeps the concurrent install');
    assert.equal(fs.readFileSync(join(root, 'plugin.json'), 'utf8'), 'new install');
    fs.unlinkSync(join(root, 'plugin.json'));
  } finally {
    fs.linkSync = linkSync;
    syncBuiltinESMExports();
  }
  assert.ok(fillEmptyRoot(root, populate), 'a filled root says when its tree was checked');
  assert.equal(fs.readFileSync(join(root, 'hooks', 'hooks.json'), 'utf8'), 'hooks');
  assert.equal(fs.statSync(root, { bigint: true }).ino, inode, 'keep the open directory in place');
});

test('restore yields to an installer that starts while a root is staged', (t) => {
  const home = fs.mkdtempSync(join(tmpdir(), 'agenv-hooks-restore-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'held');
  fs.mkdirSync(root);
  assert.equal(fillEmptyRoot(root, (target) => {
    fs.writeFileSync(join(target, 'copy.json'), 'restored');
    fs.writeFileSync(join(root, 'installed.json'), 'new install');
  }), false);
  assert.deepEqual(fs.readdirSync(root), ['installed.json']);
});

for (const collisions of [1, 2]) {
  test(collisions === 1 ? 'retains the settled bundle in the same scan'
    : 'preserves the previous snapshot and retries on a scan without a new event', (t) => {
    const home = fs.mkdtempSync(join(tmpdir(), 'agenv-hooks-retention-'));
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
