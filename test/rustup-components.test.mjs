// packageLists.rustupComponents: the components each rustup toolchain holds, one item per toolchain and component
// ('<toolchain> <component>'), against a throwaway home and a fake rustup. Save reads every toolchain rustup lists,
// with the toolchain's own host triple cut from each component name as rustup component add takes it; load adds a
// missing one with rustup component add --toolchain <t> <c>, after the toolchain action of the same load, and a
// second load has nothing to do. A scope may name an item of the list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listAdapter, planLists, readLists } from '../src/profiles/lists.mjs';
import { COVERAGE, uncovered } from '../src/profiles/sections.mjs';
import { applyLoad, planLoad } from '../src/profiles/load.mjs';
import { openJournal } from '../src/journal.mjs';
import { loadSupport } from '../src/inventory.mjs';
import { checkScope } from '../src/scope.mjs';
import { fakeCommand } from './fixtures/fake-manager.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST = 'x86_64-unknown-linux-gnu';
const STABLE = 'stable-' + HOST;
const NIGHTLY = 'nightly-2026-01-01-' + HOST;

// rustup as it answers: toolchain list with the default marked, component list --installed with each name carrying
// its target (rust-src carries none, a cross target's rust-std carries that target), and a linked toolchain that has
// no components to list.
const RUSTUP = String.raw`
const fs = require('fs');
const st = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, 'utf8'));
const args = process.argv.slice(2);
st.calls.push(['rustup', ...args].join(' '));
const save = () => fs.writeFileSync(process.env.FAKE_STATE, JSON.stringify(st));
const fail = (text) => { process.stderr.write(text + '\n'); save(); process.exit(1); };
const host = (t) => t.split('-').slice(-4).join('-');
const at = (flag) => args[args.indexOf(flag) + 1];
const cmd = args.slice(0, 2).join(' ');
if (cmd === 'toolchain list') process.stdout.write(st.toolchains.map((t, i) => t + (i === 0 ? ' (default)' : '')).join('\n') + '\n');
else if (cmd === 'toolchain install') { st.toolchains.push(args[2]); st.components[args[2]] = ['cargo', 'rustc', 'rust-std'].map((c) => c + '-' + host(args[2])); }
else if (cmd === 'component list') {
  const t = at('--toolchain');
  if (st.linked.includes(t)) fail("error: toolchain '" + t + "' does not support components");
  if (!st.toolchains.includes(t)) fail("error: toolchain '" + t + "' is not installed");
  process.stdout.write(st.components[t].join('\n') + '\n');
} else if (cmd === 'component add') {
  const t = at('--toolchain');
  if (!st.toolchains.includes(t)) fail("error: toolchain '" + t + "' is not installed");
  const c = args.at(-1);
  st.components[t].push(c === 'rust-src' || /wasm32/.test(c) ? c : c + '-' + host(t));
}
save();
`;

function machine(t, { toolchains, components, linked = [] }) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-rustup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  mkdirSync(home, { recursive: true });
  fakeCommand(bin, 'rustup', RUSTUP);
  // winget answers export with no packages, so a save adds the package of each list manager installed some other way.
  fakeCommand(bin, 'winget', "const a = process.argv.slice(2); if (a[0] === 'export') require('fs').writeFileSync(a[a.indexOf('--output') + 1], JSON.stringify({ Sources: [] }));");
  const stateFile = path.join(root, 'state.json');
  writeFileSync(stateFile, JSON.stringify({ calls: [], toolchains, components, linked }));
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  const env = { ...base, PATH: bin + path.delimiter + path.dirname(process.execPath), FAKE_STATE: stateFile };
  const ctx = { env, platform: process.platform, arch: process.arch, home, applicationRoot: ROOT, userEnv: new Map(), userPath: () => '' };
  return { root, home, ctx, state: () => JSON.parse(readFileSync(stateFile, 'utf8')) };
}

test('the list is covered for save and load', () => {
  assert.ok(COVERAGE.packageLists.save.how);
  assert.deepEqual(uncovered({ packageLists: { rustupComponents: [] } }), []);
});

test('save reads the components of every toolchain rustup lists, each without its toolchain\'s own target', async (t) => {
  const m = machine(t, {
    toolchains: [STABLE, 'local-build'],
    linked: ['local-build'],
    components: { [STABLE]: ['cargo-' + HOST, 'rust-analyzer-' + HOST, 'rust-src', 'rust-std-' + HOST, 'rust-std-wasm32-unknown-unknown', 'rustc-' + HOST] },
  });
  const profile = { packageLists: { rustupToolchains: [STABLE], rustupComponents: [STABLE + ' cargo'] } };
  const lists = await readLists({ profile, ctx: m.ctx, file: () => null });
  assert.deepEqual(lists.skipped, []);
  assert.deepEqual(lists.values['packageLists.rustupComponents'], ['cargo', 'rust-analyzer', 'rust-src', 'rust-std', 'rust-std-wasm32-unknown-unknown', 'rustc'].map((c) => STABLE + ' ' + c));
  assert.deepEqual(m.state().calls, ['rustup toolchain list', 'rustup toolchain list', 'rustup component list --installed --toolchain ' + STABLE, 'rustup component list --installed --toolchain local-build']);
});

test('load adds a missing component to its toolchain after the toolchain install of the same load, and a second load has nothing to do', async (t) => {
  const m = machine(t, { toolchains: [STABLE], components: { [STABLE]: ['cargo-' + HOST, 'rustc-' + HOST, 'rust-std-' + HOST] } });
  const profile = { packageLists: { rustupToolchains: [STABLE, NIGHTLY], rustupComponents: [STABLE + ' cargo', STABLE + ' rust-analyzer', NIGHTLY + ' rustfmt'] } };
  let desired;
  const plan = async () => {
    ({ desired } = await planLists({ profile, ctx: m.ctx }));
    return planLoad({ dataRoot: m.root, profile: { files: [], dirs: [] }, home: m.home, support: loadSupport(), lists: desired });
  };
  const first = await plan();
  const actions = first.plan.actions.map((a) => a.action);
  assert.deepEqual(actions.map((a) => [a.inputs.list, a.inputs.item]).sort(), [
    ['packageLists.rustupComponents', NIGHTLY + ' rustfmt'],
    ['packageLists.rustupComponents', STABLE + ' rust-analyzer'],
    ['packageLists.rustupToolchains', NIGHTLY],
  ]);
  const after = (item) => desired.find((d) => d.inputs.item === item).after;
  assert.deepEqual(after(NIGHTLY + ' rustfmt'), ['list:packageLists.rustupToolchains:' + NIGHTLY]);
  assert.deepEqual(after(STABLE + ' rust-analyzer'), []);
  const stateRoot = path.join(m.root, 'state');
  const run = await applyLoad({ planned: first, approval: first.digest, stateRoot, journal: openJournal({ stateRoot, home: m.home }), adapters: { lists: listAdapter({ profile, ctx: m.ctx }) } });
  assert.deepEqual(run.results.map((r) => r.status), ['changed', 'changed', 'changed'], JSON.stringify(run.results.map((r) => r.evidence[0].summary)));
  const changes = m.state().calls.filter((c) => !/ list/.test(c));
  assert.deepEqual(changes.slice().sort(), ['rustup component add --toolchain ' + NIGHTLY + ' rustfmt', 'rustup component add --toolchain ' + STABLE + ' rust-analyzer', 'rustup toolchain install ' + NIGHTLY]);
  assert.ok(changes.indexOf('rustup toolchain install ' + NIGHTLY) < changes.indexOf('rustup component add --toolchain ' + NIGHTLY + ' rustfmt'), changes.join('\n'));
  assert.deepEqual((await plan()).plan.actions, []);
});

test('a scope may name a rustup component the profile holds', () => {
  const profile = { packageLists: { rustupComponents: [STABLE + ' rust-analyzer'] } };
  const ctx = { platform: process.platform, home: os.tmpdir() };
  const lists = checkScope({ file: 'scopes/dev.json', tools: [], skills: {}, files: [], lists: { 'packageLists.rustupComponents': [STABLE + ' rust-analyzer'] } }, profile, ctx);
  assert.deepEqual([...lists.get('packageLists.rustupComponents')], [STABLE + ' rust-analyzer']);
});

test('a rustup installed some other way joins the winget list once for its two lists', async (t) => {
  const m = machine(t, { toolchains: [STABLE], components: { [STABLE]: ['cargo-' + HOST] } });
  const profile = { packageLists: { wingetPackages: [], rustupToolchains: [STABLE], rustupComponents: [STABLE + ' cargo'] } };
  const lists = await readLists({ profile, ctx: m.ctx, file: () => null });
  assert.deepEqual(lists.values['packageLists.wingetPackages'], ['Rustlang.Rustup']);
});
