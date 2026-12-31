// packageLists.goTools: the binaries go install put in GOBIN, or in the bin folder of GOPATH's first entry, each as
// '<package path>@<module version>', against a throwaway home and a fake go. Save reads them with go version -m and
// leaves out one built from a local checkout with a note; load runs go install <package path>@<version> for each one
// missing or at another version, and a second load has nothing to do. A scope may name an item of the list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listAdapter, planLists, readLists } from '../src/profiles/lists.mjs';
import { uncovered } from '../src/profiles/sections.mjs';
import { applyLoad, planLoad } from '../src/profiles/load.mjs';
import { openJournal } from '../src/journal.mjs';
import { loadSupport } from '../src/inventory.mjs';
import { checkScope } from '../src/scope.mjs';
import { fakeCommand } from './fixtures/fake-manager.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const GOPLS = 'golang.org/x/tools/gopls';
const LINT = 'github.com/golangci/golangci-lint';

// go as it answers: go env prints one value per line (an empty line for an unset GOBIN), go version -m <folder> prints
// each Go binary there with its main package (path) and module (mod), and go install puts the binary of the package's
// last element in that folder, replacing one of the same name.
const GO = String.raw`
const fs = require('fs'); const path = require('path');
const st = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, 'utf8'));
const args = process.argv.slice(2);
st.calls.push(['go', ...args].join(' '));
const save = () => fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st));
if (args[0] === 'env') process.stdout.write(st.gobin + '\n' + st.gopath + '\n');
else if (args[0] === 'version' && args[1] === '-m') {
  const dir = args[2];
  process.stdout.write(st.bins.map((b) => path.join(dir, b.file) + ': go1.23.4\n\tpath\t' + b.path + '\n\tmod\t' + b.mod + '\t' + b.version + '\t' + (b.version === '(devel)' ? '' : 'h1:fixture=') + '\n\tdep\tgolang.org/x/mod\tv0.20.0\th1:fixture=\n\tbuild\t-compiler=gc\n').join(''));
} else if (args[0] === 'install') {
  const [pkg, version] = args[1].split('@');
  const file = pkg.split('/').at(-1) + (process.platform === 'win32' ? '.exe' : '');
  st.bins = st.bins.filter((b) => b.file !== file).concat({ file, path: pkg, mod: st.modules[pkg] ?? pkg, version });
}
save();
`;

function machine(t, { bins = [], gobin = '', gopath, modules = {} } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-go-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  const gp = gopath ?? path.join(home, 'go');
  mkdirSync(path.join(gp.split(path.delimiter)[0], 'bin'), { recursive: true });
  if (gobin) mkdirSync(gobin, { recursive: true });
  fakeCommand(bin, 'go', GO);
  fakeCommand(bin, 'winget', "const a = process.argv.slice(2); if (a[0] === 'export') require('fs').writeFileSync(a[a.indexOf('--output') + 1], JSON.stringify({ Sources: [] }));");
  const stateFile = path.join(root, 'state.json');
  writeFileSync(stateFile, JSON.stringify({ calls: [], bins, gobin, gopath: gp, modules }));
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  const env = { ...base, PATH: bin + path.delimiter + path.dirname(process.execPath), FAKE_STATE: stateFile };
  const ctx = { env, platform: process.platform, arch: process.arch, home, applicationRoot: ROOT, userEnv: new Map(), userPath: () => '' };
  return { root, home, gopath: gp, ctx, state: () => JSON.parse(readFileSync(stateFile, 'utf8')) };
}

const exe = (name) => name + (process.platform === 'win32' ? '.exe' : '');

test('the list is covered for save and load', () => {
  assert.deepEqual(uncovered({ packageLists: { goTools: [] } }), []);
});

test('save reads each go-installed binary as its package path at its module version, leaving out a local build', async (t) => {
  const m = machine(t, {
    bins: [
      { file: exe('gopls'), path: GOPLS, mod: GOPLS, version: 'v0.16.2' },
      { file: exe('golangci-lint'), path: LINT + '/cmd/golangci-lint', mod: LINT, version: 'v1.61.0' },
      { file: exe('tool'), path: 'example.com/local/cmd/tool', mod: 'example.com/local', version: '(devel)' },
    ],
  });
  const profile = { packageLists: { goTools: [] } };
  const lists = await readLists({ profile, ctx: m.ctx, file: () => null });
  assert.deepEqual(lists.skipped, []);
  assert.deepEqual(lists.values['packageLists.goTools'], [GOPLS + '@v0.16.2', LINT + '/cmd/golangci-lint@v1.61.0']);
  assert.deepEqual(lists.notes.map((n) => n.key), ['packageLists.goTools']);
  assert.match(lists.notes[0].note, /tool.* is left out: it was built from a local checkout \(example\.com\/local\/cmd\/tool at \(devel\)\)/);
  assert.deepEqual(m.state().calls, ['go env GOBIN GOPATH', 'go version -m ' + path.join(m.gopath, 'bin')]);
});

test('go install writes into GOBIN when it is set, else the bin folder of the first GOPATH entry', async (t) => {
  const first = machine(t, { gopath: path.join(os.tmpdir(), 'agenv-go-first-' + process.pid) + path.delimiter + path.join(os.tmpdir(), 'agenv-go-second') });
  t.after(() => rmSync(path.join(os.tmpdir(), 'agenv-go-first-' + process.pid), { recursive: true, force: true }));
  await readLists({ profile: { packageLists: { goTools: [] } }, ctx: first.ctx, file: () => null });
  assert.equal(first.state().calls[1], 'go version -m ' + path.join(os.tmpdir(), 'agenv-go-first-' + process.pid, 'bin'));
  const gobin = machine(t, { gobin: path.join(os.tmpdir(), 'agenv-gobin-' + process.pid) });
  t.after(() => rmSync(path.join(os.tmpdir(), 'agenv-gobin-' + process.pid), { recursive: true, force: true }));
  await readLists({ profile: { packageLists: { goTools: [] } }, ctx: gobin.ctx, file: () => null });
  assert.equal(gobin.state().calls[1], 'go version -m ' + path.join(os.tmpdir(), 'agenv-gobin-' + process.pid));
});

test('load installs a missing tool and one at another version with go install, and a second load has nothing to do', async (t) => {
  const m = machine(t, { bins: [{ file: exe('gopls'), path: GOPLS, mod: GOPLS, version: 'v0.15.0' }], modules: { [LINT + '/cmd/golangci-lint']: LINT } });
  const profile = { packageLists: { goTools: [GOPLS + '@v0.16.2', LINT + '/cmd/golangci-lint@v1.61.0'] } };
  const plan = async () => planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: (await planLists({ profile, ctx: m.ctx })).desired });
  const first = await plan();
  assert.deepEqual(first.plan.actions.map((a) => a.action.inputs.item).sort(), [LINT + '/cmd/golangci-lint@v1.61.0', GOPLS + '@v0.16.2']);
  const stateRoot = path.join(m.root, 'state');
  const run = await applyLoad({ planned: first, approval: first.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status), ['changed', 'changed'], JSON.stringify(run.results.map((r) => r.evidence[0].summary)));
  assert.deepEqual(m.state().calls.filter((c) => c.startsWith('go install')).sort(), ['go install ' + LINT + '/cmd/golangci-lint@v1.61.0', 'go install ' + GOPLS + '@v0.16.2']);
  assert.deepEqual((await plan()).plan.actions, []);
});

test('a go installed some other way joins the winget list as its package', async (t) => {
  const m = machine(t, { bins: [{ file: exe('gopls'), path: GOPLS, mod: GOPLS, version: 'v0.16.2' }] });
  const lists = await readLists({ profile: { packageLists: { wingetPackages: [], goTools: [GOPLS + '@v0.16.2'] } }, ctx: m.ctx, file: () => null });
  assert.deepEqual(lists.values['packageLists.wingetPackages'], ['GoLang.Go']);
});

test('a scope may name a go tool the profile holds', () => {
  const profile = { packageLists: { goTools: [GOPLS + '@v0.16.2'] } };
  const lists = checkScope({ file: 'scopes/dev.json', tools: [], skills: {}, files: [], lists: { 'packageLists.goTools': [GOPLS + '@v0.16.2'] } }, profile, { platform: process.platform, home: os.tmpdir() });
  assert.deepEqual([...lists.get('packageLists.goTools')], [GOPLS + '@v0.16.2']);
});
