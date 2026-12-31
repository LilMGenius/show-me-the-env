// What a machine can download or build again, so that no save, backup, restore or bulk copy carries it, each entry with the reason a
// person reads. The profile save, the offline transfer, the ignored-file store and the bulk copy all ask here and hold no list of
// their own.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEPENDENCIES = 'dependencies a package manager installs again';
const VIRTUAL_ENVIRONMENT = 'virtual environments their tool makes again';
const TOOL_CACHE = 'caches a development tool writes again';
const BUILD_OUTPUT = 'build output the project makes again';

// Names only a tool gives a folder, at any depth.
const BY_NAME = new Map([
  ...['node_modules', 'bower_components'].map((name) => [name, DEPENDENCIES]),
  ['.venv', VIRTUAL_ENVIRONMENT],
  ...['__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.nox', '.next', '.nuxt', '.svelte-kit', '.turbo', '.parcel-cache']
    .map((name) => [name, TOOL_CACHE]),
]);

// Names people give their own folders too. One counts only when a file the tool keeps inside it, or a manifest beside it, proves
// that a tool made it. electron-builder reads a project's icons and installer files from build/ (its buildResources default), so a
// package.json naming it proves the opposite there.
const PACKAGE_JSON = /^package\.json$/i;
const BY_PROOF = [
  { names: ['venv', 'env', 'virtualenv'], inside: 'pyvenv.cfg', reason: VIRTUAL_ENVIRONMENT },
  { names: ['vendor'], beside: /^composer\.json$/i, reason: DEPENDENCIES },
  { names: ['build'], beside: PACKAGE_JSON, unless: /"electron-builder"/, reason: BUILD_OUTPUT },
  { names: ['dist', 'out', 'coverage'], beside: PACKAGE_JSON, reason: BUILD_OUTPUT },
  { names: ['.cache'], beside: PACKAGE_JSON, reason: TOOL_CACHE },
  { names: ['target'], beside: /^(?:cargo\.toml|pom\.xml)$/i, reason: BUILD_OUTPUT },
  { names: ['build', '.gradle'], beside: /^(?:build|settings)\.gradle(?:\.kts)?$/i, reason: BUILD_OUTPUT },
  { names: ['build', 'dist'], beside: /^(?:pyproject\.toml|setup\.py)$/i, reason: BUILD_OUTPUT },
  { names: ['build', 'out'], inside: 'CMakeCache.txt', reason: BUILD_OUTPUT },
  { names: ['bin', 'obj'], beside: /\.(?:cs|fs|vb)proj$/i, reason: BUILD_OUTPUT },
  { names: ['library', 'temp'], beside: /^ProjectSettings$/i, reason: BUILD_OUTPUT }, // a Unity project's import cache
];

// The header a tool writes to mark a folder as its cache, whatever its name (https://bford.info/cachedir/): Cargo, uv and Gradle do.
const CACHE_TAG = 'Signature: 8a477f597d28d172789f06886806bc55';

// Where each package manager keeps its downloads: the folders below a variable it reads, the files that can name another folder and
// the setting's pattern, and its defaults below a home folder. A default counts below any home, so the account folder of an earlier
// Windows on a second drive is read like this one.
const STORES = [
  { tool: 'npm', env: { npm_config_cache: [''] }, files: ['.npmrc'], setting: /^\s*cache\s*=\s*(.+)$/m,
    homes: ['AppData/Local/npm-cache', '.npm/_cacache', '.npm/_npx'] },
  { tool: 'pnpm', env: { npm_config_store_dir: [''], PNPM_HOME: ['store'] }, setting: /^\s*store-dir\s*=\s*(.+)$/m,
    files: ['.npmrc', 'AppData/Local/pnpm/config/rc', '.config/pnpm/rc', 'Library/Preferences/pnpm/rc'],
    homes: ['.pnpm-store', 'AppData/Local/pnpm/store', 'AppData/Local/pnpm-cache', 'Library/pnpm/store', 'Library/Caches/pnpm', '.local/share/pnpm/store', '.cache/pnpm'] },
  { tool: 'Yarn', env: { YARN_CACHE_FOLDER: [''], YARN_GLOBAL_FOLDER: ['cache'] }, files: ['.yarnrc'], setting: /^\s*cache-folder\s+(.+)$/m,
    homes: ['AppData/Local/Yarn/Cache', 'AppData/Local/Yarn/Berry/cache', 'Library/Caches/Yarn', '.cache/yarn', '.yarn/berry/cache'] },
  { tool: 'Bun', env: { BUN_INSTALL_CACHE_DIR: [''], BUN_INSTALL: ['install/cache'] }, files: ['.bunfig.toml'], setting: /^\[install\.cache\][^[]*?^\s*dir\s*=\s*(.+)$/m,
    homes: ['.bun/install/cache'] },
  { tool: 'pip', env: { PIP_CACHE_DIR: [''] }, setting: /^\s*cache-dir\s*=\s*(.+)$/m,
    files: ['AppData/Roaming/pip/pip.ini', 'pip/pip.ini', '.config/pip/pip.conf', '.pip/pip.conf', 'Library/Application Support/pip/pip.conf'],
    homes: ['AppData/Local/pip/Cache', 'Library/Caches/pip', '.cache/pip'] },
  { tool: 'uv', env: { UV_CACHE_DIR: [''] }, files: ['AppData/Roaming/uv/uv.toml', '.config/uv/uv.toml'], setting: /^\s*cache-dir\s*=\s*(.+)$/m,
    homes: ['AppData/Local/uv/cache', '.cache/uv'] },
  { tool: 'NuGet', env: { NUGET_PACKAGES: [''], NUGET_HTTP_CACHE_PATH: [''] }, setting: /key="globalPackagesFolder"\s+value=("[^"]+")/i,
    files: ['AppData/Roaming/NuGet/NuGet.Config', '.nuget/NuGet/NuGet.Config'],
    homes: ['.nuget/packages', 'AppData/Local/NuGet/v3-cache', '.local/share/NuGet/v3-cache'] },
  { tool: 'Cargo', env: { CARGO_HOME: ['registry', 'git'] }, homes: ['.cargo/registry', '.cargo/git'] },
  { tool: 'Go', env: { GOMODCACHE: [''], GOCACHE: [''], GOPATH: ['pkg/mod'] }, setting: /^GOMODCACHE=(.+)$/m,
    files: ['AppData/Roaming/go/env', '.config/go/env', 'Library/Application Support/go/env'],
    homes: ['go/pkg/mod', 'AppData/Local/go-build', '.cache/go-build', 'Library/Caches/go-build'] },
  { tool: 'Gradle', env: { GRADLE_USER_HOME: ['caches', 'wrapper/dists'] }, homes: ['.gradle/caches', '.gradle/wrapper/dists'] },
  { tool: 'Maven', files: ['.m2/settings.xml'], setting: /<localRepository>\s*([^<]+?)\s*<\/localRepository>/, homes: ['.m2/repository'] },
];
// Variables that move the folder a default is written below.
const BASES = { LOCALAPPDATA: 'AppData/Local/', XDG_CACHE_HOME: '.cache/', XDG_DATA_HOME: '.local/share/' };
// A default a source tree could hold as well counts only with what the tool keeps inside it.
const INSIDE = new Map([['go/pkg/mod', 'cache/download']]);

const DEFAULTS = STORES.flatMap(({ tool, homes }) => homes.map((home) => ({ tool, tail: '/' + home.toLowerCase(), inside: INSIDE.get(home) })));
const storeReason = (tool) => tool + ' downloads, fetched again when needed';
const keyOf = (folder) => path.resolve(folder).split(path.sep).join('/').toLowerCase();

// The text of a file that may not be there. One that is there and cannot be read stops the run, since a guess could leave out a
// folder nobody can have again or carry one nobody needs.
function textOf(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return '';
    throw error;
  }
}

// The folders this machine's own settings name, as key to tool. A setting naming the home folder or one above it is passed over: it
// would leave out everything.
function namedStores(home, env) {
  const named = new Map();
  const expand = (value) => value.trim().replace(/^"(.*)"$/, (_, text) => text.replaceAll('\\\\', '\\')).replace(/^'(.*)'$/, '$1').replace(/^~(?=[\\/]|$)/, () => home)
    .replace(/\$\{user\.home\}/g, () => home).replace(/\$\{(?:env\.)?(\w+)\}|%(\w+)%/g, (_, a, b) => env[a ?? b] ?? '');
  const add = (tool, value, below) => {
    const folder = value ? expand(value) : '';
    if (!path.isAbsolute(folder)) return;
    const key = keyOf(path.join(folder, below));
    if (!(keyOf(home) + '/').startsWith(key + '/')) named.set(key, tool);
  };
  for (const { tool, env: variables = {}, files = [], setting, homes } of STORES) {
    // GOPATH can list several folders, and Go keeps its modules below the first.
    for (const [variable, folders] of Object.entries(variables)) for (const below of folders) add(tool, env[variable]?.split(path.delimiter)[0], below);
    for (const file of files) add(tool, textOf(path.join(home, file)).match(setting)?.[1], '');
    for (const [variable, base] of Object.entries(BASES)) for (const tail of homes) if (tail.startsWith(base)) add(tool, env[variable], tail.slice(base.length));
  }
  return named;
}

// Answers, for one folder, why it can be had again, or null for a folder to keep. It reads the disk only where a name alone proves
// nothing.
export function rebuildable({ home = os.homedir(), env = process.env } = {}) {
  const named = namedStores(home, env);
  const proven = (folder, { inside, beside, unless }) => {
    if (inside) return fs.existsSync(path.join(folder, inside));
    const parent = path.dirname(folder);
    const manifest = fs.readdirSync(parent).find((name) => beside.test(name));
    return manifest !== undefined && !(unless && unless.test(textOf(path.join(parent, manifest))));
  };
  return (folder) => {
    const key = keyOf(folder);
    const name = key.slice(key.lastIndexOf('/') + 1);
    if (BY_NAME.has(name)) return BY_NAME.get(name);
    const store = named.get(key) ?? DEFAULTS.find(({ tail, inside }) => key.endsWith(tail) && (!inside || fs.existsSync(path.join(folder, inside))))?.tool;
    if (store) return storeReason(store);
    const proof = BY_PROOF.find((row) => row.names.includes(name) && proven(folder, row));
    if (proof) return proof.reason;
    const tag = path.join(folder, 'CACHEDIR.TAG');
    return fs.existsSync(tag) && textOf(tag).startsWith(CACHE_TAG) ? TOOL_CACHE : null;
  };
}

// The same answer for a path below root: the reason of the outermost folder on its way that can be had again. Each folder is asked
// once. directory says that the path itself is a folder.
export function rebuildableBelow(root, again) {
  const known = new Map([['.', null]]);
  const ask = (rel) => {
    if (!known.has(rel)) known.set(rel, ask(path.posix.dirname(rel)) ?? again(path.join(root, rel)));
    return known.get(rel);
  };
  return (rel, directory = false) => ask(directory ? rel : path.posix.dirname(rel));
}
