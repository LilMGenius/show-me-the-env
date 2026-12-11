// agenv load --tool-archive <tool>=<file>: a tool's planned download is taken from a file the
// person brought, checked against the sha256 agenv itself carries for that download, so no request
// leaves the machine for it; and the node 26.15.0 tarball digests a machine pinned to it needs.
// Every tool, address and archive here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRegistry } from '../src/adapters.mjs';
import { load } from '../src/commands/load.mjs';
import { builtinRegistry } from '../src/inventory.mjs';
import { openJournal } from '../src/journal.mjs';
import { lifecycleAdapter, planOperation, route, unsupported } from '../src/lifecycle.mjs';
import { run } from '../src/runtime.mjs';

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'agenv.mjs');
const sha = (b) => createHash('sha256').update(b).digest('hex');

function tmp(t, label) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-archive-' + label + '-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// From https://nodejs.org/dist/v26.15.0/SHASUMS256.txt and https://nodejs.org/dist/v24.22.1/SHASUMS256.txt: the .tar.gz on
// Linux, the .tar.xz on macOS.
const NODE = {
  '26.15.0': {
    'linux-x64': 'a531f5c08156828506cb0db029ef0ed4c4411482a2961763bcb1408ff2dbc0c0',
    'linux-arm64': '7fee839b2ac4e5f1ed4cf56c2e484b317e9ca8e06b7829fa10ba465a98251e67',
    'darwin-x64': '6ea62e191315c53c3151e0e28ea4bf7c170b72872774d34f9d7176b5f411aa22',
    'darwin-arm64': '301ba5407ac685098145d542eebcba79937595064d4b65a57a94321821c2cf1f',
  },
  '24.22.1': {
    'linux-x64': 'eb6728e77c576a35162c122c45ccadf224d89ff00abc8dae46cc2897c6002d7c',
    'linux-arm64': '33c37be234ba8bee041961047b19160f4d7d0f164e8e246f78bdd10feff148b3',
    'darwin-x64': '65e450f90a6eaacd5000f611861c4ce65fadc87f813795dc4ed0c0e5f2fca2d4',
    'darwin-arm64': '654ba79de6155647e22321932b45f2a1ccb705976cc337c9b8e278beb085a628',
  },
};

// GNU tar unpacks .tar.xz only through an external xz program, which a minimal Linux image lacks (a lab VM image had none on
// 2026-12-11 and node's unpack failed there), so Linux takes the .tar.gz nodejs.org publishes beside it; macOS's tar reads xz itself.
test('node plans each tarball with the sha256 its SHASUMS256.txt lists, a .tar.gz on Linux and a .tar.xz on macOS', async (t) => {
  const node = (await builtinRegistry()).get('node');
  const home = tmp(t, 'node');
  for (const [version, targets] of Object.entries(NODE)) {
    for (const [target, sha256] of Object.entries(targets)) {
      const [platform, arch] = target.split('-');
      const [ext, unpack] = platform === 'linux' ? ['.tar.gz', '-xzf'] : ['.tar.xz', '-xJf'];
      for (const operation of ['install', 'update']) {
        const planned = planOperation(node, operation, { platform, arch, home, env: {} }, { version });
        const fetches = planned.steps.filter((s) => s.fetch).map((s) => [s.fetch.url, s.fetch.sha256]);
        assert.deepEqual(fetches, [['https://nodejs.org/dist/v' + version + '/node-v' + version + '-' + target + ext, sha256]], operation + ' node ' + version + ' on ' + target);
        assert.deepEqual(planned.steps.find((s) => s.run)?.run.slice(0, 2), ['tar', unpack], operation + ' node ' + version + ' on ' + target + ' unpacks with tar ' + unpack);
      }
    }
  }
});

const SRC = 'https://tools.example/invented';
const ALL = ['windows', 'macos', 'linux'];
const no = unsupported('an invented tool has no such operation', SRC);
const ops = (r) => ({ install: r, update: r, configure: no, repair: no, auth: no, service: no, uninstall: no });
const ARCHIVES = { archived: Buffer.from('archived 1.0.0, an invented archive\n'), bundled: Buffer.from('bundled 1.0.0, another invented archive\n') };
const unpacked = (ctx, id, version) => path.join(ctx.installRoot, id, 'v' + version, id + '.tar');

// A tool whose route fetches its archive with a sha256 the route carries, as node's tarball route does.
const carried = (id) => lifecycleAdapter({
  id, commands: [id], sources: [SRC],
  detect: async (ctx) => {
    const file = unpacked(ctx, id, '1.0.0');
    const installed = existsSync(file) && readFileSync(file).equals(ARCHIVES[id]);
    return { id, installed, executable: installed, route: installed ? { version: '1.0.0', realPath: file } : null };
  },
  operations: ops(route({ os: ALL, name: 'invented release archive', source: SRC, permissions: ['network', 'write-home'], plan: (ctx, { version }) => [{ fetch: { url: SRC + '/' + id + '-' + version + '.tar', sha256: sha(ARCHIVES[id]), as: 'archive', to: unpacked(ctx, id, version) } }], verify: (after, { version }) => after.installed === true && after.route?.version === version })),
});
const missing = async () => ({ installed: false });
// A route that reads the digest of what it downloads from the network when it runs.
const fetched = lifecycleAdapter({ id: 'fetched', commands: ['fetched'], sources: [SRC], detect: missing, operations: ops(route({ os: ALL, name: 'invented checksum feed', source: SRC, plan: () => [], apply: async () => { throw new Error('this route never runs here'); } })) });
// A route that downloads nothing agenv could take from a file.
const packaged = lifecycleAdapter({ id: 'packaged', commands: ['packaged'], sources: [SRC], detect: missing, operations: ops(route({ os: ALL, name: 'invented package manager', source: SRC, plan: (ctx, { version }) => [{ run: ['invented-pm', 'install', 'packaged@' + version] }] })) });
// A tool already at its pinned version, so a load plans nothing for it.
const present = lifecycleAdapter({ id: 'present', commands: ['present'], sources: [SRC], detect: async () => ({ installed: true, executable: true, route: { version: '1.0.0' } }), operations: ops(route({ os: ALL, source: SRC, plan: () => [] })) });

// A disposable machine and profile; the load runs with these adapters, a download cache of its own
// and a fetch that refuses every request, recording it.
function world(t, tools) {
  const root = tmp(t, 'w');
  const home = path.join(root, 'home');
  const dataRoot = path.join(root, 'profile');
  mkdirSync(home, { recursive: true });
  mkdirSync(dataRoot, { recursive: true });
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify({ files: [], dirs: [], tools: tools.map((id) => ({ id, version: '1.0.0' })) }));
  const stateRoot = path.join(root, 'state');
  const cacheDir = path.join(root, 'cache');
  const installRoot = path.join(root, 'tools');
  const requests = [];
  const fetchImpl = async (url) => { requests.push(String(url)); throw new Error('no request may leave the machine: ' + url); };
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.AGENV_DATA_ROOT;
  const m = { home, stateRoot, installRoot, platform: process.platform, arch: process.arch, env, journal: () => openJournal({ stateRoot, home }), registry: createRegistry([carried('archived'), carried('bundled'), fetched, packaged, present]), toolCtx: { cacheDir, fetchImpl } };
  const file = (name, bytes) => { const f = path.join(root, name); writeFileSync(f, bytes); return f; };
  // What bin/agenv.mjs makes of an error with an exit code, so a refusal reads as the command's answer.
  const agenv = async (values) => {
    try { return await load({ 'data-root': dataRoot, ...values }, m); }
    catch (e) { if (e.exitCode === undefined) throw e; return { exitCode: e.exitCode, lines: [e.message] }; }
  };
  const untouched = () => {
    assert.ok(!existsSync(stateRoot), 'the journal never opened');
    assert.ok(!existsSync(cacheDir), 'nothing went into the download cache');
    assert.ok(!existsSync(installRoot), 'nothing was installed');
    assert.deepEqual(requests, [], 'no request left the machine');
  };
  return { root, home, dataRoot, env, requests, file, agenv, untouched, installRoot };
}

// The values bin/agenv.mjs parses from the printed next command.
function valuesOf(argv) {
  const values = {};
  for (let i = 2; i < argv.length; i += 2) {
    const key = argv[i].slice(2);
    if (key === 'tool-archive') (values[key] ??= []).push(argv[i + 1]);
    else values[key] = argv[i + 1];
  }
  return values;
}

test('a load takes each matching archive from its file, with the same digest, and no request leaves the machine', async (t) => {
  const w = world(t, ['archived', 'bundled']);
  const files = { archived: w.file('archived-1.0.0.tar', ARCHIVES.archived), bundled: w.file('bundled-1.0.0.tar', ARCHIVES.bundled) };
  const flags = ['archived=' + files.archived, 'bundled=' + files.bundled];
  const preview = await w.agenv({ 'tool-archive': flags });
  assert.equal(preview.exitCode, 3, preview.lines.join('\n'));
  for (const id of ['archived', 'bundled']) {
    const line = preview.lines.find((l) => l.startsWith('install ' + id + ' 1.0.0'));
    assert.ok(line?.includes('archive from ' + files[id]), 'the preview names the file: ' + preview.lines.join('\n'));
  }
  w.untouched();
  const plain = await w.agenv({});
  assert.equal(plain.plan.digest, preview.plan.digest, 'the flag leaves the approval digest as it was');
  assert.deepEqual(preview.next, ['agenv', 'load', '--data-root', w.dataRoot, '--tool-archive', flags[0], '--tool-archive', flags[1], '--approve', preview.plan.digest]);
  assert.ok(preview.lines.at(-1).includes('--tool-archive') && preview.lines.at(-1).includes(files.bundled), preview.lines.at(-1));

  const applied = await w.agenv(valuesOf(preview.next));
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  assert.deepEqual(w.requests, [], 'no request left the machine');
  for (const id of ['archived', 'bundled']) assert.deepEqual(readFileSync(path.join(w.installRoot, id, 'v1.0.0', id + '.tar')), ARCHIVES[id]);
  const again = await w.agenv({});
  assert.equal(again.exitCode, 0, 'a second load has nothing to do: ' + again.lines.join('\n'));
  // A bake script runs the same command again on a machine that already holds the tools: the files go unused, said once each.
  const repeat = await w.agenv({ 'tool-archive': flags });
  assert.equal(repeat.exitCode, 0, 'the same load with its archives has nothing to do: ' + repeat.lines.join('\n'));
  for (const id of ['archived', 'bundled']) assert.ok(repeat.lines.some((l) => l.includes(files[id]) && l.includes('not used')), id + "'s file is named as not used: " + repeat.lines.join('\n'));
  assert.deepEqual(w.requests, [], 'no request left the machine');
});

test('a file whose sha256 is not the digest agenv carries exits 2 naming both, and changes nothing', async (t) => {
  const w = world(t, ['archived']);
  const good = await w.agenv({ 'tool-archive': ['archived=' + w.file('good.tar', ARCHIVES.archived)] });
  const bytes = Buffer.from('not the archive agenv carries a digest for\n');
  const other = w.file('other.tar', bytes);
  for (const approve of [undefined, good.plan?.digest]) {
    const r = await w.agenv({ 'tool-archive': ['archived=' + other], ...(approve ? { approve } : {}) });
    const text = r.lines.join('\n');
    assert.equal(r.exitCode, 2, text);
    for (const part of ['--tool-archive', other, sha(bytes), sha(ARCHIVES.archived)]) assert.ok(text.includes(part), part + ' is not named in: ' + text);
  }
  w.untouched();
});

test('a tool the load does not plan, a route without a carried digest, a missing file and a malformed value each exit 2', async (t) => {
  const w = world(t, ['archived', 'present', 'fetched', 'packaged']);
  const file = w.file('archive.tar', ARCHIVES.archived);
  const absent = path.join(w.root, 'absent.tar');
  const cases = [
    ['elsewhere=' + file, /no install or update of elsewhere/],
    ['fetched=' + file, /invented checksum feed/],
    ['packaged=' + file, /invented package manager/],
    ['archived=' + absent, /absent\.tar/],
    ['archived', /<tool>=<file>/],
    ['=' + file, /<tool>=<file>/],
    ['archived=', /<tool>=<file>/],
  ];
  for (const [value, why] of cases) {
    const r = await w.agenv({ 'tool-archive': [value] });
    const text = r.lines.join('\n');
    assert.equal(r.exitCode, 2, value + ': ' + text);
    assert.match(text, /--tool-archive/, value);
    assert.match(text, why, value);
  }
  w.untouched();
});

test('an archive for a tool already at its pinned version is not used and changes nothing', async (t) => {
  const w = world(t, ['present']);
  const file = w.file('present-1.0.0.tar', ARCHIVES.archived);
  const r = await w.agenv({ 'tool-archive': ['present=' + file] });
  const text = r.lines.join('\n');
  assert.equal(r.exitCode, 0, text);
  assert.ok(r.lines.some((l) => l.startsWith('--tool-archive present=') && l.includes(file) && l.includes('not used')), text);
  w.untouched();
});

test('agenv load takes --tool-archive and refuses a value that is not <tool>=<file>', { timeout: 120_000 }, async (t) => {
  const w = world(t, []);
  const help = await run({ executable: process.execPath, args: [bin, '--help'], env: w.env, timeoutMs: 60_000 });
  assert.match(help.stdout.text, /--tool-archive <tool>=<file>/);
  const r = await run({ executable: process.execPath, args: [bin, 'load', '--data-root', w.dataRoot, '--tool-archive', 'archived', '--json'], env: w.env, timeoutMs: 60_000 });
  assert.equal(r.exit, 2);
  assert.match(r.stdout.text + r.stderr.text, /--tool-archive takes <tool>=<file>/);
});

// The file is read twice, at the check and at the copy into the cache; one swapped in between is
// a change since the plan and never reaches the cache under the digest it no longer has.
test('a file that changes after its check exits 4, and nothing enters the download cache', async (t) => {
  const { checkToolArchives, parseToolArchives, placeToolArchives } = await import('../src/tool-archive.mjs');
  const root = tmp(t, 'changed');
  const file = path.join(root, 'archived-1.0.0.tar');
  writeFileSync(file, ARCHIVES.archived);
  const ctx = { platform: process.platform, arch: process.arch, home: root, installRoot: path.join(root, 'tools'), cacheDir: path.join(root, 'cache') };
  const toolPlan = [{ id: 'archived', operation: 'install', version: '1.0.0', preflight: planOperation(carried('archived'), 'install', ctx, { version: '1.0.0' }) }];
  const checked = await checkToolArchives(parseToolArchives({ 'tool-archive': ['archived=' + file] }), toolPlan);
  writeFileSync(file, 'swapped in after the check\n');
  await assert.rejects(placeToolArchives(checked, ctx), (e) => e.exitCode === 4 && e.message.includes(sha(ARCHIVES.archived)));
  assert.deepEqual(readdirSync(ctx.cacheDir), []);
});
