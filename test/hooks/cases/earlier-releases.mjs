// What releases under earlier names and layouts left on a machine.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assert, assertContains, read, test } from '../harness.mjs';
import { RETIRED_BACKUP_SUFFIXES, RETIRED_COPY_MARK, RETIRED_HOOK_NAME, RETIRED_LAYOUTS, RETIRED_PLUGINS, RETIRED_STATE_DIR } from '../../../src/hooks/retired.mjs';
import { CACHE_OF, assertNoReparsePoint, healthy, replayHook, runFrom, stageCodexCache, stageEngine, statusOf, writeSettings } from '../staging.mjs';

// The engine shipped as the plugin show-me-the-env, and before that as a plugin of its own, until it
// moved into agenv (CASE-38). A root of either earlier name is restored from the plugin that carries
// it now.
const EARLIER = RETIRED_PLUGINS.map((p) => [p.marketplace, p.plugin]);
for (const [host, [marketplace, earlier]] of ['codex', 'claude'].flatMap((h) => EARLIER.map((e) => [h, e]))) {
  test('CASE-38: a ' + host + ' root of the earlier plugin name ' + earlier + ' is restored from the plugin that carries the engine now', (sb) => {
    const hostArgs = host === 'codex' ? ['codex'] : [];
    const old = stageEngine(sb, host, '1.18.0', { plugin: marketplace + '/' + earlier });
    sb.runAt(old, 'heal', ...hostArgs, '--announce');
    const now = stageEngine(sb, host, '0.97.0');
    rmSync(dirname(old), { recursive: true, force: true });

    const healed = sb.runAt(now, 'heal', ...hostArgs, '--changed-only').out;
    assert(healed.includes('1.18.0'), 'the restore should be reported, got: ' + healed);
    assertNoReparsePoint(old);
    const r = replayHook(sb, old, 'heal', ...hostArgs, '--changed-only');
    assert(r.status === 0, 'the session\'s hook should run the engine agenv carries, got ' + r.status + ': ' + r.stdout + r.stderr);
    const roots = JSON.parse(read(join(sb.home, CACHE_OF[host][0], '../../agenv-hooks/roots.json')));
    assert(Object.keys(roots).some((root) => root.endsWith('/show-me-the-env/agenv/0.97.0')),
      'a heal from a folder inside a version root records the version root, got ' + Object.keys(roots));
  });
}

// Measured 2026-12-05: 0.97.0 restored show-me-the-env/1.18.0 as a real folder
// whose bin, docs, hooks, scripts, src and test were junctions, and Codex failed
// the hook with "unsupported plugin entry type: ...\1.18.0\bin" (CASE-39).
test('CASE-39: a root restored as links by an earlier release becomes a copy with no reparse point at any depth', (sb) => {
  sb.install('shScript', 'case39', 'codex');
  const older = stageCodexCache(sb, '1.0.0');
  const installed = stageCodexCache(sb, '1.1.0');
  // The installed version itself holds a link, which the copy must follow.
  mkdirSync(join(sb.dir, 'case39-shared'));
  writeFileSync(join(sb.dir, 'case39-shared/data.txt'), 'shared\n');
  symlinkSync(join(sb.dir, 'case39-shared'), join(installed, 'shared'), 'junction');
  // What the earlier release left: the old root holding only junctions.
  rmSync(older, { recursive: true, force: true });
  mkdirSync(older);
  symlinkSync(join(installed, 'components'), join(older, 'components'), 'junction');

  const status = statusOf(sb, 'codex');
  assert(/emptied root\s+demo\/1\.0\.0/.test(status) && !status.includes('healthy'),
    'a root holding links must read as broken, got:\n' + status);
  sb.run('heal', 'codex', '--changed-only');
  assertNoReparsePoint(older);
  assert(read(join(older, 'shared/data.txt')) === 'shared\n', 'a link inside the installed version is copied as real files');
  assert(runFrom(older).stdout.includes('ran 1.1.0'), 'the session\'s hook should run the installed version');
  assert(existsSync(join(sb.dir, 'case39-shared/data.txt')), 'replacing the links must not follow them');
  sb.run('heal', 'codex', '--changed-only');
  assert(existsSync(join(older, 'components/check/dist/cli.js')), 'a copy the restore recorded must survive the next heal');
  healthy(sb, 'codex');
});

test('CASE-42: a state folder of the earlier name moves whole, with what it holds, on first use', (sb) => {
  const earlier = join(sb.home, '.codex', RETIRED_STATE_DIR);
  mkdirSync(earlier, { recursive: true });
  writeFileSync(join(earlier, 'roots.json'), '{"seen":"before"}');
  writeFileSync(join(earlier, 'last-run.log'), '2026-12-01T00:00:00\trecorded-by-the-earlier-release\n');
  const out = statusOf(sb, 'codex');
  assert(out.includes('recorded-by-the-earlier-release'), 'the new code must read the earlier run log, got:\n' + out);
  assert(!existsSync(earlier), 'the earlier folder must be renamed, not copied');
  assert(read(join(sb.home, '.codex/agenv-hooks/roots.json')) === '{"seen":"before"}', 'what the folder held must arrive intact');
});

test('CASE-42: a state folder that already exists under the new name is kept, and the earlier one is left for sessions that still write to it', (sb) => {
  const earlier = join(sb.home, '.codex', RETIRED_STATE_DIR);
  mkdirSync(earlier, { recursive: true });
  writeFileSync(join(earlier, 'last-run.log'), '2026-12-01T00:00:00\tfrom-the-earlier-folder\n');
  mkdirSync(join(sb.home, '.codex/agenv-hooks'), { recursive: true });
  writeFileSync(join(sb.home, '.codex/agenv-hooks/last-run.log'), '2026-12-02T00:00:00\tfrom-the-current-folder\n');
  const out = statusOf(sb, 'codex');
  assert(out.includes('from-the-current-folder') && !out.includes('from-the-earlier-folder'), 'the current folder wins, got:\n' + out);
  assert(read(join(earlier, 'last-run.log')).includes('from-the-earlier-folder'), 'the earlier folder is not touched');
});

test('CASE-42: a backup an earlier release made is the pristine one, so no second backup of an already patched file is made', (sb) => {
  const plugin = sb.install('shScript', 'case42bak', 'codex');
  const earlier = join(plugin, 'hooks/hooks.json') + RETIRED_BACKUP_SUFFIXES.codex[0];
  writeFileSync(earlier, read(join(plugin, 'hooks/hooks.json')));
  sb.run('heal', 'codex');
  assert(!existsSync(join(plugin, 'hooks/hooks.json.codex-agenv-hooks.bak')), 'a second backup would hold a patched file as if it were the original');
  assert(existsSync(earlier), 'the earlier backup stays where it was');
});

test('CASE-42: the settings backup of an earlier release is the pristine one too', (sb) => {
  writeSettings(sb, 'node C:\\Users\\<name>\\hook.js');
  writeFileSync(sb.settingsFile + RETIRED_BACKUP_SUFFIXES.settings[0], read(sb.settingsFile));
  sb.run('heal', 'claude');
  assertContains(sb.settingsFile, 'C:/Users/<name>/hook.js');
  assert(!existsSync(sb.settingsFile + '.agenv-hooks.bak'), 'no second backup beside the earlier one');
});

test('CASE-42: a copy the earlier release marked is still read as a copy, and is recopied once another version is installed', (sb) => {
  sb.install('shScript', 'case42mark', 'codex');
  const older = stageCodexCache(sb, '1.0.0');
  sb.run('heal', 'codex', '--changed-only');
  const first = stageCodexCache(sb, '1.1.0');
  rmSync(older, { recursive: true, force: true });
  sb.run('heal', 'codex', '--changed-only');
  assert(runFrom(older).stdout.includes('ran 1.1.0'), 'the removed root is restored as a copy of the installed version');
  renameSync(join(older, '.agenv-restored'), join(older, RETIRED_COPY_MARK));
  rmSync(first, { recursive: true, force: true });
  stageCodexCache(sb, '1.2.0');
  sb.run('heal', 'codex', '--changed-only');
  assert(runFrom(older).stdout.includes('ran 1.2.0'), 'a copy marked the earlier way must follow the installed version, not read as an install of its own');
  assert(existsSync(join(older, '.agenv-restored')) && !existsSync(join(older, RETIRED_COPY_MARK)), 'the recopy carries the current mark');
});

// What a session opened before the engine moved runs: the dispatcher of an earlier layout, named
// by the hook command it loaded, under the root it loaded it from.
const replayEarlier = (sb, root, layout, ...args) => {
  const r = spawnSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32/cmd.exe'),
    ['/d', '/s', '/c', '"cmd /c "' + join(root, layout.dir, 'run-hook.cmd') + '" ' + RETIRED_HOOK_NAME + ' ' + args.join(' ') + '"'],
    { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true,
      env: { ...process.env, HOME: sb.home, USERPROFILE: sb.home, PATH: sb.dir + ';' + process.env.PATH } });
  sb.settle();
  return r;
};

for (const layout of RETIRED_LAYOUTS) {
  test('CASE-42: a root restored for a session opened under the earlier layout ' + layout.dir + ' still runs its hooks', (sb) => {
    sb.install('shScript', 'case42bridge', 'codex');
    const old = stageEngine(sb, 'codex', '1.0.0');
    sb.runAt(old, 'heal', 'codex', '--announce');
    const installed = stageEngine(sb, 'codex', '1.1.0');
    rmSync(old, { recursive: true, force: true });
    assert(replayEarlier(sb, old, layout, 'heal', 'codex', '--changed-only').status !== 0, 'the removed root breaks the earlier layout\'s hook before repair');
    sb.runAt(installed, 'heal', 'codex', '--changed-only');
    const r = replayEarlier(sb, old, layout, 'heal', 'codex', '--announce');
    assert(r.status === 0 && /hook file\(s\) checked/.test(r.stdout), 'the earlier layout\'s hook should run the engine, got ' + r.status + ': ' + r.stdout + r.stderr);
    assertNoReparsePoint(old);
    assert(existsSync(join(old, 'hook-dispatch/run-hook.cmd')), 'the copy still carries the current dispatcher');
  });
}
