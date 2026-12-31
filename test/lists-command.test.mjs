// agenv lists: a person adds an item to, or takes one out of, a list of the profile manifest agenv save does not
// fill from the machine (npmGlobals, pathEntries, skillPackages, codexPlugins.marketplace), and starts or stops a
// list save fills whole (packageLists.<manager>, ghExtensions, vscodeExtensions, windowsSettings, skillLinks.repositories). Each change is a preview with a
// digest, and --approve <digest> writes only that change, every other byte of manifest.json as it was. Every data
// root here is a temporary folder holding an invented manifest; no real profile is read or written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../bin/agenv.mjs';

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// A manifest as agenv writes one (two spaces, LF) and the same values as an editor on Windows might keep them
// (four spaces, CRLF), so a change that rewrote the file in agenv's own layout would show in either.
const PROFILE = {
  $comment: 'Invented values only.',
  npmGlobals: ['example-cli@1.0.0'],
  pathEntries: ['{HOME}/.local/bin'],
  skillPackages: [{ source: 'https://github.com/example/skills-a' }],
  skillInstall: { args: ['add', '<source>', '--global', '-y'] },
  packageLists: { uvTools: ['ruff python=3.12'] },
  ghExtensions: [],
  files: [],
  dirs: [],
};
const STYLES = {
  'two spaces, LF': JSON.stringify(PROFILE, null, 2) + '\n',
  'four spaces, CRLF': JSON.stringify(PROFILE, null, 4).replaceAll('\n', '\r\n') + '\r\n',
};

function world(t, text = STYLES['two spaces, LF']) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'agenv-lists-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'profile');
  mkdirSync(dir);
  const file = path.join(dir, 'manifest.json');
  writeFileSync(file, text);
  const env = { ...process.env, AGENV_STATE_ROOT: path.join(root, 'state') };
  delete env.AGENV_DATA_ROOT;
  const cli = async (...args) => {
    const r = await main([...args, '--data-root', dir, '--json'], env);
    let json = null;
    try { json = JSON.parse(r.text); } catch { /* a usage error prints text */ }
    return { exit: r.exitCode, text: r.text, json };
  };
  // The preview, then the same command approving its digest.
  const approve = async (...args) => {
    const preview = await cli(...args);
    assert.equal(preview.exit, 3, preview.text);
    const done = await cli(...args, '--approve', preview.json.preview.digest);
    assert.equal(done.exit, 0, done.text);
    return { preview, done };
  };
  return { root, dir, file, env, cli, approve, bytes: () => readFileSync(file, 'utf8') };
}

// The text after a change is the text before with one span inserted: the change touched no other byte.
function inserted(before, after) {
  let i = 0;
  while (i < before.length && before[i] === after[i]) i++;
  const tail = before.length - i;
  assert.equal(after.slice(after.length - tail), before.slice(i), 'the bytes after the insertion are the bytes that followed it');
  return after.slice(i, after.length - tail);
}

const ITEMS = [
  ['skillPackages', 'https://github.com/example/skills-b', (p) => p.skillPackages.push({ source: 'https://github.com/example/skills-b' })],
  ['npmGlobals', 'example-two@2.0.0', (p) => p.npmGlobals.push('example-two@2.0.0')],
  ['pathEntries', '{HOME}/go/bin', (p) => p.pathEntries.push('{HOME}/go/bin')],
];

for (const [layout, text] of Object.entries(STYLES)) {
  test('add and remove round-trip byte for byte (' + layout + ')', async (t) => {
    for (const [key, item, change] of ITEMS) {
      const w = world(t, text);
      await w.approve('lists', 'add', key, item);
      const after = w.bytes();
      const want = structuredClone(PROFILE);
      change(want);
      assert.deepEqual(JSON.parse(after), want, key);
      const span = inserted(text, after);
      assert.ok(!text.includes('\r\n') || !/(^|[^\r])\n/.test(span), key + ': the inserted lines end as the file\'s lines do');
      assert.ok(span.includes(text.includes('\r\n') ? '\r\n        ' : '\n    '), key + ': the item sits at the list\'s own indentation');
      await w.approve('lists', 'remove', key, item);
      assert.equal(w.bytes(), text, key + ': removing the item restores every byte');
    }
  });
}

test('the preview prints the change and its digest and writes nothing', async (t) => {
  const w = world(t);
  const before = w.bytes();
  const r = await w.cli('lists', 'add', 'npmGlobals', 'example-two@2.0.0');
  assert.equal(r.exit, 3, r.text);
  assert.equal(r.json.status, 'needs-consent');
  assert.match(r.json.preview.digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(r.json.preview.change, ['- 4     "example-cli@1.0.0"', '+ 4     "example-cli@1.0.0",', '+ 5     "example-two@2.0.0"']);
  assert.deepEqual(r.json.next.slice(-2), ['--approve', r.json.preview.digest]);
  assert.equal(w.bytes(), before);
  const plain = await main(['lists', 'add', 'npmGlobals', 'example-two@2.0.0', '--data-root', w.dir], w.env);
  assert.equal(plain.exitCode, 3);
  assert.match(plain.text, /^add example-two@2\.0\.0 to npmGlobals in .+manifest\.json$/m);
  assert.match(plain.text, new RegExp('to write this change run: agenv lists add npmGlobals example-two@2\\.0\\.0 --data-root .+ --approve ' + r.json.preview.digest));
  assert.equal(w.bytes(), before);
});

test('remove takes an npm package by its name and a skill package by any spelling of its source', async (t) => {
  const w = world(t);
  const before = w.bytes();
  const npm = await w.approve('lists', 'remove', 'npmGlobals', 'example-cli');
  assert.equal(npm.preview.json.preview.item, 'example-cli@1.0.0');
  assert.deepEqual(JSON.parse(w.bytes()).npmGlobals, []);
  await w.approve('lists', 'add', 'npmGlobals', 'example-cli@1.0.0');
  assert.equal(w.bytes(), before);
  await w.approve('lists', 'remove', 'skillPackages', 'https://github.com/Example/Skills-A.git');
  assert.deepEqual(JSON.parse(w.bytes()).skillPackages, []);
});

test('each refusal exits 2 and leaves the manifest as it was', async (t) => {
  const w = world(t);
  const before = w.bytes();
  const refused = [
    [['add', 'skillPackages', 'https://github.com/example/skills-a.git'], /skillPackages already holds https:\/\/github\.com\/example\/skills-a/],
    [['add', 'npmGlobals', 'example-cli@2.0.0'], /npmGlobals already holds example-cli@1\.0\.0/],
    [['add', 'npmGlobals', 'example-two'], /exact version/],
    [['add', 'pathEntries', '{HOME}\\.local\\bin\\'], /pathEntries already holds \{HOME\}\/\.local\/bin/],
    [['add', 'pathEntries', 'go/bin'], /relative/],
    [['add', 'pathEntries', path.join(os.homedir(), 'go', 'bin')], /write it as \{HOME\}\/go\/bin/],
    [['remove', 'npmGlobals', 'example-two'], /npmGlobals holds no example-two/],
    [['remove', 'npmGlobals', 'example-cli@9.9.9'], /npmGlobals holds no example-cli@9\.9\.9; it holds example-cli@1\.0\.0/],
    [['remove', 'skillPackages', 'https://github.com/example/other'], /skillPackages holds no https:\/\/github\.com\/example\/other/],
    [['add', 'packageLists.uvTools', 'black python=3.12'], /agenv save fills packageLists\.uvTools/],
    [['remove', 'packageLists.uvTools', 'ruff python=3.12'], /agenv save fills packageLists\.uvTools/],
    [['add', 'claudePlugins.enabled', 'example@market'], /agenv save keeps it/],
    [['add', 'tools', 'codex'], /--select/],
    [['add', 'keepRunning', 'example'], /agenv save keeps it/],
    [['add', 'git', 'user.name=x'], /not a list agenv lists changes/],
    [['add', 'npmGlobals'], /names no item/],
    [['add', 'packageLists.uvTools'], /already keeps packageLists\.uvTools/],
    [['remove', 'packageLists.bunGlobals'], /keeps no packageLists\.bunGlobals/],
    [['add', 'unknownList', 'x'], /agenv lists takes .+, not: unknownList/],
    [['rename', 'npmGlobals', 'x'], /agenv lists takes add or remove/],
    [['add', 'npmGlobals', 'a@1.0.0', 'b@1.0.0'], /agenv lists takes add or remove/],
  ];
  for (const [args, why] of refused) {
    const r = await w.cli('lists', ...args);
    assert.equal(r.exit, 2, args.join(' ') + ': ' + r.text);
    assert.match(r.text, why, args.join(' '));
  }
  assert.equal(w.bytes(), before);
});

// A Codex plugin a machine adds from a marketplace the profile gives an address (src/profiles/lists.mjs), kept in the
// codexPlugins section beside that address; a profile without the section gets one.
test('a codexPlugins.marketplace item is <plugin>@<marketplace>, kept in the codexPlugins section', async (t) => {
  const marketplaces = { 'example-market': 'https://example.invalid/example-market.git' };
  const w = world(t, JSON.stringify({ ...PROFILE, codexPlugins: { marketplaces } }, null, 2) + '\n');
  await w.approve('lists', 'add', 'codexPlugins.marketplace', 'lsp-kit@example-market');
  assert.deepEqual(JSON.parse(w.bytes()).codexPlugins, { marketplaces, marketplace: ['lsp-kit@example-market'] });
  const refused = await w.cli('lists', 'add', 'codexPlugins.marketplace', 'lsp-kit');
  assert.equal(refused.exit, 2, refused.text);
  assert.match(refused.text, /<plugin>@<marketplace>/);
  await w.approve('lists', 'remove', 'codexPlugins.marketplace', 'lsp-kit@example-market');
  assert.deepEqual(JSON.parse(w.bytes()).codexPlugins, { marketplaces, marketplace: [] });
  const bare = world(t);
  await bare.approve('lists', 'add', 'codexPlugins.marketplace', 'lsp-kit@example-market');
  assert.deepEqual(JSON.parse(bare.bytes()).codexPlugins, { marketplace: ['lsp-kit@example-market'] });
});

test('an npm package a pinned tool installs stays in that pin', async (t) => {
  const w = world(t, JSON.stringify({ ...PROFILE, tools: [{ id: 'codex', version: '0.1.0' }] }, null, 2) + '\n');
  const before = w.bytes();
  const r = await w.cli('lists', 'add', 'npmGlobals', '@openai/codex@0.1.0');
  assert.equal(r.exit, 2, r.text);
  assert.match(r.text, /declares @openai\/codex, owned by tools\[0\] \(codex\)/);
  assert.equal(w.bytes(), before);
});

test('a data root that is not a profile is refused', async (t) => {
  const w = world(t);
  const empty = path.join(w.root, 'empty');
  mkdirSync(empty);
  const none = await main(['lists', 'add', 'npmGlobals', 'example-two@2.0.0', '--data-root', empty], w.env);
  assert.equal(none.exitCode, 2, none.text);
  assert.match(none.text, /no profile manifest\.json/);
  const product = readFileSync(path.join(APP, 'manifest.json'), 'utf8');
  const app = await main(['lists', 'add', 'npmGlobals', 'example-two@2.0.0', '--data-root', APP], w.env);
  assert.equal(app.exitCode, 2, app.text);
  assert.match(app.text, /product manifest/);
  assert.equal(readFileSync(path.join(APP, 'manifest.json'), 'utf8'), product);
});

test('a stale digest writes nothing', async (t) => {
  const w = world(t);
  const first = await w.cli('lists', 'add', 'npmGlobals', 'example-two@2.0.0');
  assert.equal(first.exit, 3, first.text);
  // Another approved change lands between the preview and its approval.
  await w.approve('lists', 'add', 'pathEntries', '{HOME}/go/bin');
  const between = w.bytes();
  const late = await main(['lists', 'add', 'npmGlobals', 'example-two@2.0.0', '--data-root', w.dir, '--approve', first.json.preview.digest], w.env);
  assert.equal(late.exitCode, 3, late.text);
  assert.match(late.text.split('\n')[0], /is not the digest of this preview, so nothing changed/);
  assert.equal(w.bytes(), between);
  // A digest approves only the change it was printed for.
  const fresh = await w.cli('lists', 'add', 'npmGlobals', 'example-two@2.0.0');
  const other = await w.cli('lists', 'add', 'npmGlobals', 'example-three@3.0.0', '--approve', fresh.json.preview.digest);
  assert.equal(other.exit, 3, other.text);
  assert.equal(w.bytes(), between);
});

test('a list agenv save fills is started and stopped whole, never item by item', async (t) => {
  const w = world(t);
  const before = w.bytes();
  await w.approve('lists', 'add', 'packageLists.bunGlobals');
  assert.deepEqual(JSON.parse(w.bytes()).packageLists, { uvTools: ['ruff python=3.12'], bunGlobals: [] });
  assert.equal(w.bytes(), before.replace('"ruff python=3.12"\n    ]', '"ruff python=3.12"\n    ],\n    "bunGlobals": []'));
  await w.approve('lists', 'remove', 'packageLists.bunGlobals');
  assert.equal(w.bytes(), before);
  // A profile with no packageLists at all gets the section holding the one list.
  const bare = world(t, JSON.stringify({ files: [], dirs: [] }, null, 2) + '\n');
  await bare.approve('lists', 'add', 'packageLists.bunGlobals');
  assert.equal(bare.bytes(), '{\n  "files": [],\n  "dirs": [],\n  "packageLists": {\n    "bunGlobals": []\n  }\n}\n');
});

test('windowsSettings is started and stopped whole, since save fills it from Windows', async (t) => {
  const w = world(t);
  const before = w.bytes();
  const item = await w.cli('lists', 'add', 'windowsSettings', 'long-paths');
  assert.equal(item.exit, 2, item.text);
  assert.match(item.text, /agenv save fills windowsSettings/);
  await w.approve('lists', 'add', 'windowsSettings');
  assert.deepEqual(JSON.parse(w.bytes()).windowsSettings, []);
  await w.approve('lists', 'remove', 'windowsSettings');
  assert.equal(w.bytes(), before);
});

test('skillLinks.repositories is started and stopped whole beside the discovery a person declared', async (t) => {
  const discover = { roots: ['{HOME}/Desktop'], owners: ['ExampleOrg'] };
  const w = world(t, JSON.stringify({ ...PROFILE, skillLinks: { discover } }, null, 2) + '\n');
  const before = w.bytes();
  const item = await w.cli('lists', 'add', 'skillLinks.repositories', 'ExampleOrg/kit');
  assert.equal(item.exit, 2, item.text);
  assert.match(item.text, /agenv save fills skillLinks\.repositories/);
  await w.approve('lists', 'add', 'skillLinks.repositories');
  assert.deepEqual(JSON.parse(w.bytes()).skillLinks, { discover, repositories: [] });
  await w.approve('lists', 'remove', 'skillLinks.repositories');
  assert.equal(w.bytes(), before);
});

test('agenv --help names the lists command', async () => {
  const r = await main(['--help'], process.env);
  assert.match(r.text, /^ {2}lists {3,}\S/m);
});
