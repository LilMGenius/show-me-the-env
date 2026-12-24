import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WATCH_INSTALL_FILE } from '../hooks/watch-install.mjs';
import { underTemp } from '../platform/own-user.mjs';

// The watcher runs from a copy of these folders of the package, so its code outlives the plugin cache.
const payload = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

function collect(dir, parents = []) {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => {
    const file = join(dir, entry.name);
    const name = [...parents, entry.name];
    if (entry.isDirectory()) return collect(file, name);
    if (entry.isFile()) return [[name.join('/'), readFileSync(file)]];
    throw new Error('unexpected entry in hook repair code: ' + file);
  });
}

export function watcherVersion(paths, node, hosts) {
  const files = [['hook-dispatch'], ['src', 'hooks']].flatMap((parts) => collect(join(payload, ...parts), parts));
  // The one module src/hooks shares with the hidden tasks (src/hooks/hosts.mjs imports it).
  files.push(['scripts/plugin-skills.mjs', readFileSync(join(payload, 'scripts', 'plugin-skills.mjs'))]);
  const packageRoot = payload;
  const { version } = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  const source = packageRoot.split(/[\\/]/).includes('_npx') || underTemp(packageRoot) ? null : packageRoot;
  files.push([WATCH_INSTALL_FILE, Buffer.from(JSON.stringify({ source, version, hosts }))]);
  const app = '@echo off\r\nsetlocal DisableDelayedExpansion\r\nset "HOME=%USERPROFILE%"\r\n"'
    + node.replaceAll('%', '%%') + '" "%~dp0src\\hooks\\cli.mjs" watch\r\n';
  files.push([paths.executable, Buffer.from(app)]);
  const ids = files.map(([name, bytes]) => [name, createHash('sha256').update(bytes).digest('hex')]);
  const revision = createHash('sha256').update(JSON.stringify(ids)).digest('hex');
  const target = join(paths.versionsDir, revision);
  return { files, revision, target };
}

export function prepareVersion(paths, { files, revision, target }) {
  if (existsSync(target)) {
    for (const [name, bytes] of files) {
      if (!readFileSync(join(target, name)).equals(bytes)) throw new Error('installed watcher file differs: ' + name);
    }
    return revision;
  }
  mkdirSync(paths.versionsDir, { recursive: true });
  const stage = mkdtempSync(join(paths.versionsDir, '.install-'));
  try {
    for (const [name, bytes] of files) {
      const file = join(stage, name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    }
    renameSync(stage, target);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return revision;
}
