// What several case files stage in a sandbox, and what they ask of it.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assert, REPO } from './harness.mjs';
import { HOSTS } from '../../src/hooks/hosts.mjs';

export const healthy = (sb, host) => {
  const { out } = sb.run('status', host);
  assert(out.includes('healthy'), 'expected a clean bill of health, got:\n' + out);
};

export const statusOf = (sb, host = 'claude') => sb.run('status', host).out;

export const writeSettings = (sb, command) => {
  writeFileSync(sb.settingsFile, JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] },
  }, null, 2));
};

// A Codex cache laid out the way a marketplace upgrade run by another Codex
// process leaves it on Windows: the new version installed beside the old one,
// and the old one emptied but still on disk because a live session holds it.
// The repair takes the version born last for the one installed last, and
// Windows stamps a directory's birth from a clock that ticks about every
// 16 ms, so each version is staged only once that clock has passed every
// version before it: staged back to back, two tied and the repair took the
// older one.
export function stageCodexCache(sb, version, { emptied = false } = {}) {
  const root = join(sb.home, '.codex/plugins/cache/mkt/demo', version);
  const siblings = existsSync(dirname(root)) ? readdirSync(dirname(root)) : [];
  const born = Math.max(0, ...siblings.map((v) => lstatSync(join(dirname(root), v)).birthtimeMs));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, born + 17 - Date.now()));
  mkdirSync(root, { recursive: true });
  if (emptied) return root;
  mkdirSync(join(root, '.codex-plugin'), { recursive: true });
  writeFileSync(join(root, '.codex-plugin/plugin.json'), JSON.stringify({ name: 'demo', version }));
  mkdirSync(join(root, 'components/check/dist'), { recursive: true });
  writeFileSync(join(root, 'components/check/dist/cli.js'), "console.log('ran " + version + "');\n");
  return root;
}

// What a live session's hook does: run a script under the root it loaded.
export const runFrom = (root) => spawnSync(process.execPath, [join(root, 'components/check/dist/cli.js')], { encoding: 'utf8' });

// Codex refuses a reparse point at or inside a plugin root (CASE-39), so a
// restored root must hold real files and directories at every depth.
export function assertNoReparsePoint(dir) {
  assert(!lstatSync(dir).isSymbolicLink(), 'a restored root must not be a link: ' + dir);
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = lstatSync(path);
    assert(!st.isSymbolicLink(), 'a restored root must hold no link at any depth: ' + path);
    if (st.isDirectory()) assertNoReparsePoint(path);
  }
}

// The engine itself, installed into a host's plugin cache the way the host
// installs it: one directory per version, the manifest directory marking it
// as installed. Its own sessions' hooks name the root it was loaded from.
export const CACHE_OF = { codex: ['.codex/plugins/cache', '.codex-plugin'], claude: ['.claude/plugins/cache', '.claude-plugin'] };
export const running = (oldest) => ({ processes: () => (oldest === -Infinity ? null : { at: Infinity, oldest, commands: [] }) });
export const sandboxCodex = (sb) => ({ ...HOSTS.codex, cacheDir: join(sb.home, CACHE_OF.codex[0]), stateDir: join(sb.home, '.codex/agenv-hooks') });

export function stageEngine(sb, host, version, { plugin = 'show-me-the-env/agenv' } = {}) {
  const [cache, manifest] = CACHE_OF[host];
  const root = join(sb.home, cache, plugin, version);
  for (const part of ['src/hooks', 'hook-dispatch']) cpSync(join(REPO, part), join(root, part), { recursive: true });
  cpSync(join(REPO, 'scripts/plugin-skills.mjs'), join(root, 'scripts/plugin-skills.mjs'));
  mkdirSync(join(root, manifest), { recursive: true });
  writeFileSync(join(root, manifest, 'plugin.json'), JSON.stringify({ name: plugin.split('/')[1], version }));
  return root;
}

// What an open session does on its next prompt: run the hook command it
// loaded, under the root that command names, through cmd.exe.
// A --changed-only replay leaves its heal to a background worker (CASE-44),
// which is waited for before the test reads the disk.
export const replayHook = (sb, root, ...args) => {
  const r = spawnSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32/cmd.exe'),
    ['/d', '/s', '/c', '"cmd /c "' + join(root, 'hook-dispatch/run-hook.cmd') + '" agenv-hooks ' + args.join(' ') + '"'],
    { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true,
      env: { ...process.env, HOME: sb.home, USERPROFILE: sb.home, PATH: sb.dir + ';' + process.env.PATH } });
  sb.settle();
  return r;
};
