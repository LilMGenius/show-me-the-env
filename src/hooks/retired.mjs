// The one module that spells a name this product no longer uses.
//
// Hook repair began as a plugin of its own, shipped inside agenv's plugin folder, and its files,
// state folders, backups, scheduled task and plugin caches carry that earlier name on machines it
// ran on. The engine is agenv's own code now, so nothing else here uses the name; the places on a
// machine that still do are found and moved, read or removed through the values below, and the
// rename check lists this file as the one place the earlier name stays on purpose.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DISPATCHER_FILES, MAP_FILE } from './rules.mjs';

const NAME = 'win-hooks';
const pattern = (text) => text.replace(/[.\\-]/g, '\\$&');

// The plugin that carries the engine now, as a host's registry names it.
export const CURRENT_PLUGIN = 'agenv@show-me-the-env';

// The plugins the engine was installed as before that, each <marketplace>/<plugin> in a host's plugin
// cache and <plugin>@<marketplace> in its registry. The second shares its marketplace with the current one.
export const RETIRED_PLUGINS = Object.freeze([{ marketplace: NAME, plugin: NAME }, { marketplace: 'show-me-the-env', plugin: 'show-me-the-env' }]);

// Every plugin id that is this product itself, under any name it has had: its hooks are never
// patched by itself.
export const isOwnPluginId = (id) => id.toLowerCase().includes(NAME) || /^(show-me-the-env|agenv)@/i.test(id);

// What a host's state folder was called, and what a restored copy and a backup were marked with.
export const RETIRED_STATE_DIR = NAME;
export const RETIRED_COPY_MARK = '.' + NAME + '-restored';
export const RETIRED_BACKUP_SUFFIXES = Object.freeze({ claude: ['.bak'], codex: ['.codex-' + NAME + '.bak'], settings: ['.winhooks.bak'] });

// The scheduled task of the root watcher, the folder it was installed under and what a running
// watcher of that release looks like in the process table.
export const RETIRED_TASK_NAME = 'agenv-' + NAME + '-watch';
export const RETIRED_WATCH_DIR = NAME + '-watch';
export const RETIRED_WATCHER = Object.freeze({
  like: '*\\bin\\' + NAME + '.mjs* watch*',
  script: new RegExp('\\s+"([^"]+\\\\bin\\\\' + pattern(NAME) + '\\.mjs)"\\s+watch\\s*$', 'i'),
  revision: new RegExp('^([0-9a-f]{64})\\\\bin\\\\' + pattern(NAME) + '\\.mjs$', 'i'),
});

// A host keeps its engine state in <home>/.<host>/<state folder>. A machine that has only the
// earlier folder gets it renamed whole, so the retained bundles, the records of roots seen and the
// run log carry over; a machine that has both keeps the new one, and the earlier folder stays for
// the older sessions that still write to it.
export function migrateStateDir(stateDir) {
  const earlier = join(stateDir, '..', RETIRED_STATE_DIR);
  if (existsSync(stateDir) || !existsSync(earlier)) return false;
  try { renameSync(earlier, stateDir); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  return true;
}

// The first existing backup among a suffix and the ones an earlier release used, or null.
export function existingBackup(file, suffixes) {
  return suffixes.map((s) => file + s).find((f) => existsSync(f)) ?? null;
}

// A restored copy's mark: the current one, or the earlier release's.
export function readCopyMark(root, mark) {
  for (const name of [mark, RETIRED_COPY_MARK]) {
    try { return readFileSync(join(root, name), 'utf8').trim(); } catch { /* no mark of this name */ }
  }
  return null;
}

// Where the earlier releases kept the dispatcher a session's hook command names, relative to the
// plugin root, and the hook name those commands pass. A session opened before the engine moved
// still runs from there, so a root restored for it carries a dispatcher at each of these places
// that starts the engine where it is now (CASE-42). engine is the CLI relative to the folder above dir,
// which is the plugin root the dispatcher resolves targets from.
export const RETIRED_HOOK_NAME = NAME;
export const RETIRED_LAYOUTS = Object.freeze([
  { dir: 'hooks', engine: 'src/hooks/cli.mjs' },
  { dir: 'plugins/' + NAME + '/hooks', engine: '../../src/hooks/cli.mjs' },
]);

// Lays the dispatcher at each earlier place in a root restored as a copy of an agenv install. A copy
// of anything else holds no dispatcher to lay.
export function bridgeEarlierLayouts(root) {
  const source = join(root, 'hook-dispatch');
  if (!DISPATCHER_FILES.every((name) => existsSync(join(source, name)))) return;
  for (const { dir, engine } of RETIRED_LAYOUTS) {
    const at = join(root, dir);
    mkdirSync(at, { recursive: true });
    for (const name of DISPATCHER_FILES) copyFileSync(join(source, name), join(at, name));
    writeFileSync(join(at, MAP_FILE), JSON.stringify({ [NAME]: { exec: 'node', target: engine } }, null, 2) + '\n');
  }
}
