// A package, extension or app its maker replaced is not put on a new machine beside its successor. What the
// maker says comes from the place that carries it (the npm registry, VS Code's extension control file, the
// table in src/superseded.mjs for winget, which carries nothing of the kind). Every answer here is played.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planListChange } from '../src/profiles/list-edits.mjs';
import { planLists, readLists } from '../src/profiles/lists.mjs';
import { validate } from '../src/schema.mjs';
import { fakeCommand } from './fixtures/fake-manager.mjs';

const FAKE = String.raw`
const fs = require('fs'), path = require('path');
const name = path.basename(process.argv[1]).replace(/\.cjs$/, ''), a = process.argv.slice(2);
const have = JSON.parse(process.env.FAKE_HAVE)[name] || [];
if (name === 'npm') console.log(JSON.stringify({ dependencies: Object.fromEntries(have.map((x) => [x.split('@')[0], { version: x.split('@')[1] }])) }));
else if (name === 'code') console.log(have.join('\n'));
else if (a[0] === 'export') fs.writeFileSync(a[a.indexOf('--output') + 1], JSON.stringify({ Sources: [{ SourceDetails: { Name: 'winget' }, Packages: have.map((x) => ({ PackageIdentifier: x })) }] }));
else process.exit(process.platform === 'win32' ? 0x8a150014 : 0);
`;
const NPM = { 'old-cli': 'renamed to new-cli', 'new-cli': undefined };
const VSCODE = { deprecated: { 'Example.Old-Theme': { disallowInstall: true, extension: { id: 'example.new-theme', displayName: 'New Theme' } }, 'example.brackets': { settings: ['editor.bracketPairColorization.enabled'] } } };
const answer = (status, body) => ({ status, ok: status === 200, json: async () => body });

function machine(t, { have = {}, offline = false } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-superseded-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  mkdirSync(home, { recursive: true });
  for (const n of ['npm', 'code', 'winget']) fakeCommand(bin, n, FAKE);
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  const asked = [];
  const fetch = async (url) => {
    asked.push(String(url));
    if (offline) throw new Error('getaddrinfo ENOTFOUND');
    const npm = /^https:\/\/registry\.npmjs\.org\/(.+)\/latest$/.exec(url);
    if (npm) return npm[1] in NPM ? answer(200, { version: '9.0.0', deprecated: NPM[npm[1]] }) : answer(404, {});
    return answer(200, VSCODE);
  };
  return { asked, ctx: { env: { ...base, PATH: bin + path.delimiter + path.dirname(process.execPath), FAKE_HAVE: JSON.stringify(have) }, platform: process.platform, home, fetch } };
}

const profile = {
  npmGlobals: ['old-cli@1.0.0', 'new-cli@1.0.0', 'private-cli@1.0.0'],
  vscodeExtensions: ['example.old-theme', 'example.brackets', 'example.kept'],
  packageLists: { wingetPackages: ['Microsoft.Teams.Classic', 'Microsoft.Teams'] },
};
const planned = (lists) => lists.desired.map((d) => d.inputs.item);
const leftOut = (lists) => lists.report.flatMap((r) => r.skipped ?? []);

test('load installs only the successor and says what the maker replaced each left-out item with', async (t) => {
  const lists = await planLists({ profile, ctx: machine(t).ctx });
  assert.deepEqual(planned(lists), ['new-cli@1.0.0', 'private-cli@1.0.0', 'Microsoft.Teams', 'example.kept']);
  const why = Object.fromEntries(leftOut(lists).map((s) => [s.split(' ')[0], s]));
  assert.deepEqual(Object.keys(why), ['old-cli@1.0.0', 'Microsoft.Teams.Classic', 'example.old-theme', 'example.brackets']);
  assert.match(why['old-cli@1.0.0'], /renamed to new-cli/);
  assert.match(why['Microsoft.Teams.Classic'], /Microsoft\.Teams .*https:\/\/learn\.microsoft\.com\//);
  assert.match(why['example.old-theme'], /example\.new-theme/);
  assert.match(why['example.brackets'], /editor\.bracketPairColorization\.enabled/);
});

test('a person keeps a superseded item by naming it, whatever version or letter case the list spells it in', async (t) => {
  let text = JSON.stringify(profile);
  for (const item of ['npmGlobals:old-cli', 'packageLists.wingetPackages:microsoft.teams.classic', 'vscodeExtensions:Example.Old-Theme']) text = planListChange({ text, verb: 'add', key: 'keepSuperseded', item, home: '/srv/profiles/example', dataRoot: '/profile' }).text;
  const kept = JSON.parse(text);
  assert.equal(validate('profile-manifest', kept).ok, true);
  const lists = await planLists({ profile: kept, ctx: machine(t).ctx });
  assert.deepEqual(leftOut(lists).map((s) => s.split(' ')[0]), ['example.brackets']);
  assert.throws(() => planListChange({ text, verb: 'add', key: 'keepSuperseded', item: 'old-cli', home: '/srv/profiles/example', dataRoot: '/profile' }), /npmGlobals/);
});

test('an item already here is left alone and its maker is not asked', async (t) => {
  const m = machine(t, { have: { npm: ['old-cli@1.0.0'], code: ['example.old-theme'], winget: ['Microsoft.Teams.Classic'] } });
  const lists = await planLists({ profile: { npmGlobals: ['old-cli@1.0.0'], vscodeExtensions: ['example.old-theme'], packageLists: { wingetPackages: ['Microsoft.Teams.Classic'] } }, ctx: m.ctx });
  assert.deepEqual([planned(lists), leftOut(lists), m.asked], [[], [], []]);
});

test('when a registry cannot be asked load keeps the item and says it was not checked', async (t) => {
  const m = machine(t, { offline: true });
  const lists = await planLists({ profile: { npmGlobals: ['old-cli@1.0.0', 'new-cli@1.0.0'] }, ctx: m.ctx });
  assert.deepEqual(planned(lists), ['old-cli@1.0.0', 'new-cli@1.0.0']);
  assert.match(lists.report[0].note, /not checked.*ENOTFOUND/);
  assert.equal(m.asked.length, 1, 'one failed answer is enough');
});

test('save keeps what this machine has and warns of each superseded item', async (t) => {
  const m = machine(t, { have: { npm: ['old-cli@1.0.0', 'new-cli@1.0.0'], code: ['example.old-theme'], winget: ['Microsoft.Teams.Classic'] } });
  const lists = await readLists({ profile, ctx: m.ctx, file: () => null });
  assert.deepEqual(lists.values, { npmGlobals: ['old-cli@1.0.0', 'new-cli@1.0.0'], 'packageLists.wingetPackages': ['Microsoft.Teams.Classic'], vscodeExtensions: ['example.old-theme'] });
  assert.deepEqual(lists.notes.map((n) => n.key + ' ' + n.note.split(' ')[0]), ['npmGlobals old-cli@1.0.0', 'packageLists.wingetPackages Microsoft.Teams.Classic', 'vscodeExtensions example.old-theme']);
  assert.match(lists.notes[0].note, /agenv lists add keepSuperseded npmGlobals:old-cli/);
});
