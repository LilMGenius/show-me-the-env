import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { restoreBrowsers, checkBrowser, openBrowserSettings } from '../src/browser-restore.mjs';

const id = 'abcdefghijklmnopabcdefghijklmnop';
const profile = { chromeExtensions: { profile: 'do-not-export', list: [id + ' Reader', id + ' Renamed'] } };

test('reuse matching planLists rows without treating installed as enabled or accepting a fallback profile', () => {
  const key = 'chromeExtensions.list';
  const item = id + ' Reader';
  const only = new Map([[key, new Set([item])]]);
  const row = { key, declared: 1, present: 1, missing: 0, note: 'in the Chrome profile do-not-export' };
  const lists = { report: [row], desired: [] };
  const result = () => restoreBrowsers({ profile, only, lists }).browsers[0];
  assert.equal(result().extensions[0].inventory, 'present');
  assert.equal(result().status, 'unverified');
  row.note = 'using the only signed-in Chrome profile (Default)';
  assert.equal(result().extensions[0].inventory, undefined);
  row.note = 'in the Chrome profile do-not-export';
  Object.assign(row, { present: 0, missing: 1 });
  lists.desired.push({ inputs: { list: key, item }, block: { code: 'person-step' } });
  assert.equal(result().status, 'needs-action');
  assert.match(result().extensions[0].store, /chromewebstore/);
  assert.doesNotMatch(JSON.stringify(result()), /do-not-export|Reader/);
  lists.desired[0] = { inputs: { list: key }, block: { code: 'list-unreadable' } };
  assert.equal(result().status, 'unverified');
});

test('local launch requires a chosen profile and consent, passes only internal routes and respects scope', () => {
  const calls = [];
  const launch = (args) => { calls.push(args); return true; };
  const options = { browser: 'chrome', profile, directory: 'Profile 2', confirmed: true };
  for (const directory of ['', undefined, 'Default/../test', 'Default --switch']) {
    assert.equal(openBrowserSettings({ ...options, directory }, launch), false);
  }
  assert.equal(openBrowserSettings({ ...options, confirmed: false }, launch), false);
  assert.equal(calls.length, 0);
  assert.equal(openBrowserSettings({ ...options, extensionsOnly: true }, launch), true);
  assert.deepEqual(calls[0], { browser: 'chrome', directory: 'Profile 2', urls: ['chrome://extensions/'] });
  const edge = { browserSettings: { edge: { showHomeButton: true } } };
  assert.equal(openBrowserSettings({ ...options, browser: 'edge', profile: edge }, launch), true);
  assert.deepEqual(calls[1].urls, ['edge://settings/profiles/sync', 'edge://settings/appearance']);
  const [node, ...args] = restoreBrowsers({ profile }).browsers[0].open;
  assert.ok(args.includes('--open'));
  assert.equal(spawnSync(node, args, { input: 'Default\nopen\n', windowsHide: true }).status, 2);
});

test('plans native sync and verification without consuming profile contents or reporting success', () => {
  const report = restoreBrowsers({ profile });
  assert.equal(report.status, 'unverified');
  const [chrome, edge] = report.browsers;
  assert.equal(chrome.extensions.length, 1);
  assert.equal(chrome.extensions[0].status, 'unverified');
  assert.equal(edge.extensions.length, 0);
  assert.match(chrome.syncUrl, /^chrome:\/\/settings\//);
  assert.match(edge.syncUrl, /^edge:\/\/settings\//);
  assert.doesNotMatch(JSON.stringify(report), /do-not-export|Reader|Renamed/);
});

test('scope only includes selected items and never opens another browser', () => {
  assert.deepEqual(restoreBrowsers({ profile, only: new Map() }).browsers, []);
  const only = new Map([['chromeExtensions.list', new Set([id + ' Reader'])]]);
  assert.deepEqual(restoreBrowsers({ profile, only }).browsers.map((b) => b.browser), ['chrome']);
});

test('a scoped extension check stays within scope and rejects piped approvals', async () => {
  const only = new Map([['chromeExtensions.list', new Set([id + ' Reader'])]]);
  const [chrome] = restoreBrowsers({ profile, only }).browsers;
  const [node, ...args] = chrome.check;
  const result = spawnSync(node, args, { windowsHide: true, encoding: 'utf8', input: 'enabled\n' });
  assert.equal(result.status, 2);
  assert.doesNotMatch(result.stdout, /syncSetup/);
  const checked = await checkBrowser({ browser: 'chrome', profile, extensionsOnly: true, ask: async (prompt) => {
    assert.match(prompt, /chrome:\/\/extensions/);
    return 'enabled';
  } });
  assert.equal(checked.status, 'confirmed-by-user');
  assert.equal(checked.sync, 'unverified');
});

test('a portable boolean is carried to a manual check and the plan discloses no profile labels', () => {
  const settings = { chrome: { showHomeButton: false } };
  const [chrome] = restoreBrowsers({ profile: { ...profile, browserSettings: settings } }).browsers;
  assert.deepEqual(chrome.check.slice(2), ['chrome', '--check', '--home-button=off', id]);
});

test('sync alone never proves an extension is installed or enabled', () => {
  const observations = { chrome: { sync: 'on' }, edge: { sync: 'approval-required' } };
  const result = restoreBrowsers({ profile, observations });
  assert.equal(result.browsers[0].status, 'unverified');
  assert.equal(result.browsers[1].status, 'approval-required');
  observations.chrome.extensions = { [id]: 'disabled' };
  assert.equal(restoreBrowsers({ profile, observations }).browsers[0].status, 'needs-action');
  observations.chrome.extensions[id] = 'missing';
  assert.equal(restoreBrowsers({ profile, observations }).browsers[0].extensions[0].store, 'https://chromewebstore.google.com/detail/' + id);
});

test('portable settings are allowlisted, conflicting observations need action and unsafe IDs never form links', () => {
  const request = { browserSettings: { edge: { showHomeButton: false, data: 'private-marker' } },
    edgeExtensions: { list: [id + ' Helper', '../bad?private-marker'] } };
  const observations = { edge: { sync: 'on', settings: { showHomeButton: true }, extensions: { [id]: 'enabled' }, notes: 'private-marker' } };
  const result = restoreBrowsers({ profile: request, observations });
  const edge = result.browsers[1];
  assert.equal(edge.settings[0].status, 'different');
  assert.equal(edge.status, 'needs-action');
  assert.equal(edge.invalidIds, 1);
  assert.doesNotMatch(JSON.stringify(result), /private-marker|\.\.\/bad/);
});

test('interactive verification asks only for discrete states observed in official UI and never echoes arbitrary input', async () => {
  const answers = ['on', 'off', 'enabled'];
  const seen = [];
  const report = await checkBrowser({ browser: 'chrome', profile: { ...profile, browserSettings: { chrome: { showHomeButton: false } } },
    ask: async (prompt) => { seen.push(prompt); return answers.shift(); } });
  assert.equal(report.status, 'confirmed-by-user');
  assert.ok(seen.some((prompt) => prompt.includes('chrome://extensions')));
  const unknown = await checkBrowser({ browser: 'edge', profile: {}, ask: async () => 'private-marker' });
  assert.equal(unknown.status, 'unverified');
  assert.doesNotMatch(JSON.stringify(unknown), /private-marker/);
  await assert.rejects(checkBrowser({ browser: 'other', ask: async () => 'on' }));
});
