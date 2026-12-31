import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rebuildable, rebuildableBelow } from '../src/rebuildable.mjs';

// Every folder, home and setting here is invented and lives in a disposable directory.
function tree(t, files) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agenv-rebuildable-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const put = (rel, text = '') => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  for (const [rel, text] of Object.entries(files)) put(rel, text);
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const asked = (rel, env = {}) => { fs.mkdirSync(path.join(root, rel), { recursive: true }); return rebuildable({ home, env })(path.join(root, rel)); };
  return { root, home, asked };
}

test('a folder a tool fills is left out by name at any depth, and a name that only resembles it is kept', (t) => {
  const { asked } = tree(t, {});
  for (const rel of ['node_modules', 'a/b/NODE_MODULES', 'a/.venv', 'a/__pycache__', 'a/.pytest_cache', 'a/.next', 'a/.turbo', 'a/.pnpm-store']) assert.ok(asked(rel), rel);
  for (const rel of ['my_node_modules', 'node_modules.md', 'a/venv', 'a/env', 'a/vendor', 'a/.cache', 'a/Library', 'src', 'constructor']) assert.equal(asked(rel), null, rel);
});

test('a build folder is left out only beside the manifest of the tool that made it', (t) => {
  const { asked } = tree(t, {
    'web/package.json': '{}', 'rust/Cargo.toml': '', 'java/pom.xml': '', 'android/build.gradle.kts': '', 'py/pyproject.toml': '', 'net/App.csproj': '', 'game/ProjectSettings/ProjectVersion.txt': '',
    'desk/package.json': '{"devDependencies":{"electron-builder":"1.0.0"}}', 'native/CMakeLists.txt': '', 'native/build/CMakeCache.txt': '', 'handmade/CMakeLists.txt': '',
    'py/env/pyvenv.cfg': '', 'php/composer.json': '{}',
  });
  for (const rel of ['web/build', 'web/dist', 'web/coverage', 'rust/target', 'java/target', 'android/build', 'py/build', 'net/bin', 'net/obj', 'game/Library', 'desk/dist', 'native/build', 'py/env', 'php/vendor']) assert.ok(asked(rel), rel);
  for (const rel of ['docs/build', 'web/target', 'web/bin', 'rust/build', 'android/dist', 'game/build', 'handmade/build', 'desk/build', 'web/src/build']) assert.equal(asked(rel), null, rel);
});

test('a cache a tool tagged is left out under any name, and a tag without the signature proves nothing', (t) => {
  const { asked } = tree(t, { 'models/CACHEDIR.TAG': 'Signature: 8a477f597d28d172789f06886806bc55\n# made by a tool\n', 'notes/CACHEDIR.TAG': 'my own file about caches\n' });
  assert.ok(asked('models'));
  assert.equal(asked('notes'), null);
});

test('package manager downloads are left out at their default below any home, and the files beside them are kept', (t) => {
  const { asked } = tree(t, { 'home/go/pkg/mod/cache/download/x': '' });
  const defaults = {
    npm: ['AppData/Local/npm-cache', '.npm/_cacache'], pnpm: ['AppData/Local/pnpm/store', '.local/share/pnpm/store'], Yarn: ['AppData/Local/Yarn/Cache', '.cache/yarn'],
    Bun: ['.bun/install/cache'], pip: ['AppData/Local/pip/Cache', '.cache/pip'], uv: ['AppData/Local/uv/cache', '.cache/uv'], NuGet: ['.nuget/packages', 'AppData/Local/NuGet/v3-cache'],
    Cargo: ['.cargo/registry', '.cargo/git'], Go: ['go/pkg/mod', '.cache/go-build'], Gradle: ['.gradle/caches', '.gradle/wrapper/dists'], Maven: ['.m2/repository'],
  };
  for (const [tool, folders] of Object.entries(defaults)) for (const rel of folders) assert.match(asked('home/' + rel) ?? '', new RegExp('^' + tool + ' downloads'), rel);
  assert.match(asked('old-drive/earlier-account/AppData/Local/npm-cache') ?? '', /^npm /, 'an earlier account on another drive');
  for (const rel of ['.gradle', '.m2', '.cargo/bin', '.cargo', '.bun/bin', 'AppData/Local/pnpm', 'go/src', '.nuget']) assert.equal(asked('home/' + rel), null, rel);
  assert.equal(asked('project/go/pkg/mod'), null, 'a source folder that only has the module cache path');
});

test('a store a tool setting moved is left out where the setting says', (t) => {
  const { root, home, asked } = tree(t, {
    'home/.npmrc': 'registry=https://registry.example.invalid/\nstore-dir=${STORE_ROOT}/pnpm\n', 'home/.m2/settings.xml': '<settings><localRepository>${user.home}/jars</localRepository></settings>',
    'home/.config/uv/uv.toml': "cache-dir = '~/wheels'\n", 'home/.bunfig.toml': '[install]\nexact = true\n[install.cache]\ndir = "~/bun-files"\n', 'home/.config/go/env': 'GOPRIVATE=x\nGOMODCACHE=' + path.join(os.tmpdir(), 'agenv-invented-mods') + '\n',
  });
  const env = { STORE_ROOT: path.join(root, 'stores'), npm_config_cache: path.join(root, 'fast', 'npm'), CARGO_HOME: path.join(root, 'rusty'), GOPATH: [path.join(root, 'gopher'), path.join(root, 'second')].join(path.delimiter), LOCALAPPDATA: path.join(root, 'moved') };
  for (const [rel, tool] of [['stores/pnpm', 'pnpm'], ['home/jars', 'Maven'], ['home/wheels', 'uv'], ['home/bun-files', 'Bun'], ['fast/npm', 'npm'], ['rusty/registry', 'Cargo'], ['gopher/pkg/mod', 'Go'], ['moved/pip/Cache', 'pip']]) {
    assert.match(asked(rel, env) ?? '', new RegExp('^' + tool + ' '), rel);
    if (!rel.startsWith('home/') && tool !== 'pnpm') assert.equal(asked(rel), null, rel + ' without its setting');
  }
  for (const rel of ['rusty', 'rusty/bin', 'second/pkg/mod', 'moved', 'stores']) assert.equal(asked(rel, env), null, rel);
  assert.equal(rebuildable({ home, env: { npm_config_cache: root } })(root), null, 'a setting above the home folder would leave out everything');
});

test('a path is left out for its outermost folder that can be had again, and a file is never taken for a folder', (t) => {
  const { root, home } = tree(t, { 'app/package.json': '{}', 'app/dist/node_modules/x.js': '', 'app/node_modules.d/x.js': '', 'app/lib/dist': 'a file' });
  const below = rebuildableBelow(root, rebuildable({ home, env: {} }));
  assert.equal(below('app/dist/node_modules/x.js'), below('app/dist', true));
  assert.match(below('app/dist/node_modules/x.js'), /^build output/);
  for (const rel of ['app/package.json', 'app/node_modules.d/x.js', 'app/lib/dist', 'node_modules']) assert.equal(below(rel), null, rel);
});
