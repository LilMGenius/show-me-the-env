// Which route updates a pinned tool (scripts/update-routes.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/adapters.mjs';
import { builtinRegistry } from '../src/inventory.mjs';
import { lifecycleAdapter, notApplicable, route, unsupported, userAction } from '../src/lifecycle.mjs';
import { brew, winget } from '../src/managers.mjs';
import { installRoot, updateRoutes } from '../scripts/update-routes.mjs';

const SRC = 'https://example.net/docs';
const na = notApplicable('fixture', SRC);
function tool(id, { update, install = unsupported('fixture', SRC), observation, winget = [], suppliedBy = [] }) {
  return lifecycleAdapter({ id, packages: { winget }, suppliedBy: { winget: suppliedBy }, commands: [id], sources: [SRC], detect: async () => observation, operations: { install, update, configure: na, repair: na, auth: na, service: na, uninstall: na } });
}
const copy = (manager, realPath, version = '1.0.0') => ({ installed: true, route: { manager, realPath, version } });
const absent = { installed: false, route: null };
const win = { platform: 'win32', arch: 'x64', home: 'C:\\Profiles\\example', env: { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Profiles\\example\\AppData\\Local', SystemRoot: 'C:\\Windows' } };
const wingetRoute = (verb, id) => route({ os: ['windows'], manager: 'winget', owner: 'vendor-installer', pin: 'exact', source: SRC, plan: (ctx, { version }) => winget(verb, id, version) });
const npmRoute = route({ os: ['windows', 'macos', 'linux'], manager: 'npm', owner: 'npm', pin: 'exact', source: SRC, npmPackage: 'example-tool', plan: (ctx, { version }) => [{ run: ['npm', 'install', '-g', 'example-tool@' + version] }] });
const tableRoute = route({ os: ['windows', 'macos', 'linux'], name: 'fixture archive', manager: 'tar', owner: 'agenv', pin: 'table', source: SRC, plan: () => [] });
const ROW_KEYS = ['id', 'pin', 'version', 'path', 'owner', 'route', 'package', 'source', 'root', 'steps', 'reason'];

test('a pinned tool is updated by the route whose owner installed its copy, or named with the reason none does', async () => {
  const registry = createRegistry([
    tool('vendor-tool', { winget: ['Example.Tool'], update: [wingetRoute('upgrade', 'Example.Tool')], observation: copy('vendor-installer', 'C:\\Program Files\\Example\\bin\\tool.exe', '2.0.0') }),
    tool('foreign-tool', { update: [npmRoute], observation: copy('standalone', 'C:\\Profiles\\example\\.tool\\bin\\tool.exe') }),
    tool('npm-tool', { update: [npmRoute], observation: copy('npm', 'C:\\Profiles\\example\\AppData\\Roaming\\npm\\node_modules\\example-tool\\tool.js') }),
    tool('archive-tool', { update: [tableRoute], observation: copy('agenv', 'C:\\Profiles\\example\\.local\\share\\agenv\\tools\\archive-tool\\v1\\tool.exe') }),
    tool('self-updating', { update: notApplicable('the app updates itself', SRC), observation: copy('vendor-installer', 'C:\\Program Files\\App\\app.exe') }),
    tool('person-step', { update: [userAction({ os: ['windows'], instruction: 'run example --update yourself', source: SRC })], observation: copy('msix', 'C:\\Windows\\System32\\example.exe') }),
    tool('absent-tool', { update: [wingetRoute('upgrade', 'Example.Absent')], observation: absent }),
    tool('plugin-tool', { update: [route({ os: ['windows'], manager: 'codex', pin: 'exact', source: SRC, plan: () => [] })], observation: copy('codex-plugin', 'C:\\Profiles\\example\\.codex\\plugins\\cache\\market\\plugin\\1.0.0') }),
    tool('own-scope', { update: [tableRoute], observation: copy(null, 'C:\\Profiles\\example\\Release_1\\release.exe') }),
  ]);
  const ids = ['vendor-tool', 'foreign-tool', 'npm-tool', 'archive-tool', 'self-updating', 'person-step', 'absent-tool', 'plugin-tool', 'own-scope', 'unknown-tool'];
  const out = await updateRoutes({ registry, profile: { tools: ids.map((id) => ({ id, version: '1.0.0' })) }, ctx: win, covered: ['own-scope'] });
  const by = Object.fromEntries(out.tools.map((t) => [t.id, t]));
  assert.deepEqual(ids.map((id) => [id, by[id].route]), [['vendor-tool', 'winget'], ['foreign-tool', 'none'], ['npm-tool', 'npm'], ['archive-tool', 'none'], ['self-updating', 'self'], ['person-step', 'none'], ['absent-tool', 'absent'], ['plugin-tool', 'plugin'], ['own-scope', 'covered'], ['unknown-tool', 'none']]);
  assert.deepEqual([by['vendor-tool'].package, by['vendor-tool'].source, by['vendor-tool'].root], ['Example.Tool', 'winget', 'C:\\Program Files\\Example']);
  assert.match(by['foreign-tool'].reason, /^standalone owns this copy, and the foreign-tool update route on windows changes only a copy npm installed$/);
  assert.match(by['archive-tool'].reason, /fixture archive route installs a version agenv names \(table pin\)/);
  assert.equal(by['self-updating'].reason, 'the app updates itself');
  assert.equal(by['person-step'].reason, 'only a person updates it: run example --update yourself');
  assert.match(by['unknown-tool'].reason, /no adapter/);
  // maintain.ps1 reads these rows under Set-StrictMode, where a missing key is an error.
  for (const t of out.tools) for (const k of ROW_KEYS) assert.ok(Object.hasOwn(t, k), t.id + ' lacks ' + k);
});

test('every winget package an adapter names carries the folder its detected copy lives in', async () => {
  const registry = createRegistry([
    tool('install-only', { winget: ['Example.Small', 'Example.Small.LTS'], suppliedBy: ['Example.Other'], update: unsupported('fixture', SRC), install: [wingetRoute('install', 'Example.Other')], observation: copy('vendor-installer', 'C:\\Program Files\\Other\\cmd\\other.exe') }),
    tool('not-here', { winget: ['Example.Gone'], update: [wingetRoute('upgrade', 'Example.Gone')], observation: absent }),
    tool('npm-only', { winget: ['Example.Elsewhere'], update: [npmRoute], observation: copy('npm', 'C:\\Profiles\\example\\npm\\tool.js') }),
  ]);
  const out = await updateRoutes({ registry, profile: { tools: [] }, ctx: win });
  assert.deepEqual(out.packages, ['Example.Other', 'Example.Small', 'Example.Small.LTS'].map((name) => ({ package: name, source: 'winget', adapter: 'install-only', version: '1.0.0', root: 'C:\\Program Files\\Other' })));
});

// The Winget scope updates the package the declaration names first, so it has to be the one the adapter's own routes install.
test('the first winget package a shipped adapter declares is the one its winget routes install', async () => {
  const registry = await builtinRegistry();
  const checked = [];
  for (const adapter of registry.ids().map((id) => registry.get(id)).filter((a) => a.lifecycle)) {
    const observation = copy('vendor-installer', 'C:\\Program Files\\Example\\tool.exe');
    for (const decl of [...adapter.operations.install, ...adapter.operations.update].filter((d) => d.supported && d.manager === 'winget' && d.os.includes('windows'))) {
      const [{ run }] = decl.plan(win, { version: '1.2.3' });
      const twin = createRegistry([lifecycleAdapter({ ...adapter, detect: async () => ({ ...observation, route: { ...observation.route, manager: decl.owner } }) })]);
      const out = await updateRoutes({ registry: twin, profile: { tools: [{ id: adapter.id, version: '1.2.3' }] }, ctx: win });
      assert.deepEqual([out.tools[0].package, out.tools[0].source], [run[run.indexOf('--id') + 1], run[run.indexOf('--source') + 1]], adapter.id);
      checked.push(adapter.id);
    }
  }
  assert.ok(new Set(checked).size > 3, checked.join(', '));
});

test('a manager that updates in place gets the steps its route plans', async () => {
  const mac = { platform: 'darwin', arch: 'arm64', home: '/var/example', env: {} };
  const brewRoute = route({ os: ['macos'], manager: 'brew', owner: 'homebrew', pin: 'prefix', available: async () => '1.0.0', source: SRC, plan: () => brew('upgrade', 'example-tool') });
  const registry = createRegistry([tool('brewed', { update: [brewRoute], observation: copy('homebrew', '/opt/homebrew/Cellar/example-tool/1.0.0/bin/example-tool') })]);
  const out = await updateRoutes({ registry, profile: { tools: [{ id: 'brewed', version: '1.0.0' }] }, ctx: mac });
  assert.equal(out.tools[0].route, 'command');
  assert.deepEqual(out.tools[0].steps, [{ run: ['brew', 'upgrade', 'example-tool'], env: null }]);
});

test('update routes expose npm packages owned by explicitly selected npm tools', async () => {
  const registry = createRegistry([
    tool('managed-npm', { update: [npmRoute], install: [npmRoute], observation: copy('npm', 'C:\\Profiles\\example\\npm\\node_modules\\example-tool\\bin.js') }),
  ]);
  const out = await updateRoutes({ registry, profile: { tools: [{ id: 'managed-npm', version: '1.2.3' }] }, ctx: win });
  assert.deepEqual(out.npmPackages, [{ package: 'example-tool', tool: 'managed-npm' }]);
});

test('an install folder is the first folder below a Windows install base, one MSIX package, and none under the Windows folder', () => {
  assert.equal(installRoot('C:\\Program Files\\Git\\usr\\bin\\gpg-agent.exe', win), 'C:\\Program Files\\Git');
  assert.equal(installRoot('C:\\Program Files\\WindowsApps\\Vendor.App_1.2_x64__abc\\app.exe', win), 'C:\\Program Files\\WindowsApps\\Vendor.App_1.2_x64__abc');
  assert.equal(installRoot('C:\\Profiles\\example\\AppData\\Local\\Programs\\Tool\\bin\\tool.exe', win), 'C:\\Profiles\\example\\AppData\\Local\\Programs\\Tool');
  assert.equal(installRoot('C:\\Windows\\System32\\example.exe', win), null);
  assert.equal(installRoot('C:\\Profiles\\example\\.local\\bin\\tool.exe', win), 'C:\\Profiles\\example\\.local\\bin');
  assert.equal(installRoot('/usr/local/bin/tool', { platform: 'linux', env: {} }), '/usr/local/bin');
});
