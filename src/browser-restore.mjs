// Only consume a portable agenv manifest and explicit observations from the browser's own UI.
// Chrome: https://support.google.com/chrome/answer/185277 and https://support.google.com/chrome/answer/2664769
// Edge: https://support.microsoft.com/en-us/edge/change-and-customize-sync-settings-in-microsoft-edge
import { createInterface } from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const routes = new Map([
  ['chrome', { name: 'Chrome', syncUrl: 'chrome://settings/syncSetup', menu: 'Settings > You and Google',
    store: 'https://chromewebstore.google.com/detail/' }],
  ['edge', { name: 'Edge', syncUrl: 'edge://settings/profiles/sync', menu: 'Settings > Profiles > Sync',
    store: 'https://microsoftedge.microsoft.com/addons/detail/' }],
]);
const syncStates = ['on', 'off', 'sign-in-required', 'approval-required', 'unverified'];
const extensionStates = ['enabled', 'disabled', 'missing', 'approval-required', 'unverified'];
const appearance = { showHomeButton: 'Show home button' };
const state = (value, states) => states.includes(value) ? value : 'unverified';
const idPattern = /^[a-p]{32}$/;

function summarize(states) {
  for (const pending of ['approval-required', 'sign-in-required', 'needs-action', 'unverified']) {
    if (states.includes(pending)) return pending;
  }
  return states.length ? 'confirmed-by-user' : 'not-requested';
}

function inspect(browser, profile, observation, selected, scoped) {
  const route = routes.get(browser);
  if (!route) throw new TypeError('Expected chrome or edge');
  const list = profile[browser + 'Extensions']?.list ?? [];
  const ids = new Set();
  let invalidIds = 0;
  for (const item of list) {
    if (scoped && !selected.has(item)) continue;
    const id = typeof item === 'string' ? item.split(' ')[0] : '';
    if (idPattern.test(id)) ids.add(id);
    else invalidIds++;
  }
  const sync = state(observation?.sync, syncStates);
  const settings = [];
  if (!scoped) for (const [key, label] of Object.entries(appearance)) {
    const expected = profile.browserSettings?.[browser]?.[key];
    if (typeof expected !== 'boolean') continue;
    const actual = observation?.settings?.[key];
    settings.push({ key, label, expected, status: typeof actual !== 'boolean' ? 'unverified' : actual === expected ? 'matched' : 'different' });
  }
  const extensions = [...ids].map((id) => {
    const status = state(observation?.extensions?.[id], extensionStates);
    return { id, status, ...(status === 'missing' ? { store: route.store + id } : {}) };
  });
  const states = scoped ? [] : [sync === 'off' ? 'needs-action' : sync];
  if (invalidIds) states.push('unverified');
  for (const s of settings) states.push(s.status === 'different' ? 'needs-action' : s.status);
  for (const e of extensions) states.push(['missing', 'disabled'].includes(e.status) ? 'needs-action' : e.status);
  return { browser, status: summarize(states), sync, syncUrl: route.syncUrl, appearanceUrl: browser + '://settings/appearance',
    extensionsUrl: browser + '://extensions/', settings, extensions, invalidIds };
}

// only is the Map<list key, Set<original item>> used by planLists. A scoped load must not propose profile-wide changes.
export function restoreBrowsers({ profile = {}, observations = {}, only = null, lists, declaredOnly = false } = {}) {
  const browsers = [], lines = [];
  for (const [browser, route] of routes) {
    if (declaredOnly && !profile[browser + 'Extensions'] && !profile.browserSettings?.[browser]) continue;
    const selected = only?.get(browser + 'Extensions.list');
    if (only && !selected?.size) continue;
    const row = inspect(browser, profile, observations[browser], selected, Boolean(only));
    // Reuse only this load's list decisions. A present manifest says nothing about enablement.
    const key = browser + 'Extensions.list';
    const counts = lists?.report?.find((r) => r.key === key);
    const actions = lists?.desired?.filter((d) => d.inputs?.list === key) ?? [];
    const missing = new Set(actions.map((d) => d.inputs.item?.split(' ')[0]));
    if (browser === 'chrome' && profile.chromeExtensions?.profile && counts &&
        counts.note === 'in the Chrome profile ' + profile.chromeExtensions.profile &&
        !row.invalidIds && counts.declared === row.extensions.length &&
        counts.present + counts.missing === counts.declared && counts.missing === missing.size &&
        actions.every((d) => d.block?.code === 'person-step') &&
        [...missing].every((id) => row.extensions.some((e) => e.id === id))) {
      for (const e of row.extensions) {
        e.inventory = missing.has(e.id) ? 'missing' : 'present';
        if (e.inventory === 'missing' && e.status === 'unverified') {
          e.status = 'missing';
          e.store = route.store + e.id;
          row.status = summarize([row.status, 'needs-action']);
        }
      }
    }
    const check = [process.execPath, fileURLToPath(import.meta.url), browser, '--check',
      ...(only ? ['--extensions-only'] : []),
      ...row.settings.map((s) => '--home-button=' + (s.expected ? 'on' : 'off')), ...row.extensions.map((e) => e.id)];
    browsers.push({ ...row, check, open: [...check, '--open'] });
    lines.push(route.name + ' (' + row.status + '): ' + (only ? row.extensionsUrl :
      row.syncUrl + ' (' + route.menu + '). Review Settings and Extensions in the intended profile. Complete any sign-in or device approval only there.'));
    for (const s of row.settings) lines.push(row.appearanceUrl + ' ' + s.label + ' ' + (s.expected ? 'on' : 'off') + ' (' + s.status + ')');
    for (const e of row.extensions) lines.push(row.extensionsUrl + ' ' + e.id + ' ' + e.status + (e.inventory ? ' (inventory: ' + e.inventory + ')' : '') + (e.store ? ' ' + e.store : ''));
    if (row.invalidIds) lines.push(route.name + ': invalid extension IDs omitted: ' + row.invalidIds);
  }
  return { status: summarize(browsers.map((r) => r.status)), browsers, lines };
}

// A person checks the destination UI. Accept only enumerated answers, never free-form profile or account data.
export async function checkBrowser({ browser, profile = {}, ask, extensionsOnly = false }) {
  const selected = extensionsOnly ? new Set(profile[browser + 'Extensions']?.list) : null;
  const requested = inspect(browser, profile, undefined, selected, extensionsOnly);
  const answer = async (url, what, allowed) => {
    const value = await ask(url + ' ' + what + ' [' + allowed.join('/') + '] ');
    return state(value, allowed);
  };
  const sync = extensionsOnly ? 'unverified' : await answer(requested.syncUrl, 'Settings and Extensions sync in the intended profile', syncStates);
  const settings = {}, extensions = {};
  for (const { key, label } of requested.settings) {
    const value = await answer(requested.appearanceUrl, label, ['on', 'off', 'unverified']);
    if (value !== 'unverified') settings[key] = value === 'on';
  }
  for (const { id } of requested.extensions) extensions[id] = await answer(requested.extensionsUrl, id, extensionStates);
  return inspect(browser, profile, { sync, settings, extensions }, selected, extensionsOnly);
}

// Same Windows App Paths lookup as machines/browserskill/shortcut.ps1. Never use a default
// browser or guess a profile. Validate directory existence only, without reading its contents.
function launchWindows({ browser, directory, urls }) {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return false;
  const exe = browser === 'chrome' ? 'chrome.exe' : 'msedge.exe';
  const root = browser === 'chrome' ? 'Google\\Chrome\\User Data' : 'Microsoft\\Edge\\User Data';
  const script = [
    "$ErrorActionPreference='Stop'",
    "$dir=Join-Path $env:LOCALAPPDATA $env:SMTE_ROOT",
    "if (!(Test-Path -LiteralPath (Join-Path $dir $env:SMTE_DIR) -PathType Container)) { exit 1 }",
    "foreach ($h in 'HKLM:', 'HKCU:') {",
    "  $key=Join-Path $h ('SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\' + $env:SMTE_EXE)",
    "  $app=(Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).'(default)'",
    "  if ($app -and (Split-Path -Leaf $app) -eq $env:SMTE_EXE -and (Test-Path -LiteralPath $app -PathType Leaf)) {",
    "    Start-Process -FilePath $app -ArgumentList ('--profile-directory=\"' + $env:SMTE_DIR + '\" ' + $env:SMTE_URLS)",
    "    exit 0",
    "  }",
    "}",
    "exit 1",
  ].join('\n');
  const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: 'ignore', windowsHide: true, env: { ...process.env, SMTE_EXE: exe, SMTE_ROOT: root,
      SMTE_DIR: directory, SMTE_URLS: urls.join(' ') },
  }).status === 0;
}

export function openBrowserSettings({ browser, directory, confirmed, profile, extensionsOnly = false }, launch = launchWindows) {
  if (confirmed !== true || typeof directory !== 'string' || !/^(Default|Profile [1-9]\d*)$/.test(directory)) return false;
  const row = inspect(browser, profile ?? {}, undefined, null, false);
  if (extensionsOnly && !row.extensions.length) return false;
  const urls = extensionsOnly ? [] : [row.syncUrl, ...(row.settings.length ? [row.appearanceUrl] : [])];
  if (row.extensions.length) urls.push(row.extensionsUrl);
  return launch({ browser, directory, urls });
}

// --open is an interactive local opt-in after the plan has been accepted.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [browser, ...args] = process.argv.slice(2);
  const extensionsOnly = args.includes('--extensions-only');
  const home = args.filter((v) => /^--home-button=(on|off)$/.test(v));
  const open = args.includes('--open');
  const ids = args.filter((v) => v !== '--check' && v !== '--open' && v !== '--extensions-only' && !home.includes(v));
  if (!routes.has(browser) || (open && !args.includes('--check')) || ids.some((id) => !idPattern.test(id)) || home.length > 1 || (extensionsOnly && (home.length || !ids.length))) {
    console.error('usage: node src/browser-restore.mjs chrome|edge [--check [--open]] [--extensions-only|--home-button=on|off] [extension ID ...]');
    process.exitCode = 2;
  } else {
    const profile = { [browser + 'Extensions']: { list: ids } };
    if (home.length) profile.browserSettings = { [browser]: { showHomeButton: home[0].endsWith('=on') } };
    const route = routes.get(browser);
    if (!extensionsOnly) console.log(route.name + ': ' + route.syncUrl + ' (' + route.menu + '). Sign in or approve only in the browser.');
    console.log(browser + '://extensions/');
    if (args.includes('--check')) {
      if (!process.stdin.isTTY) {
        console.error('Check the destination in person in an interactive terminal.');
        process.exitCode = 2;
      } else {
        const input = createInterface({ input: process.stdin, output: process.stdout });
        try {
          if (open) {
            const directory = await input.question('On this PC, enter only the final folder of the intended ' + route.name +
              ' profile from ' + browser + '://version (Default or Profile N), or Enter for manual navigation: ');
            const confirmed = !!directory && await input.question('Open these settings on this PC in that profile? Type open: ') === 'open';
            if (!openBrowserSettings({ browser, directory, confirmed, profile, extensionsOnly })) {
              console.log('Use the displayed addresses manually in your intended profile.');
            }
          }
          const result = await checkBrowser({ browser, profile, extensionsOnly, ask: (q) => input.question(q) });
          console.log(JSON.stringify(result));
          if (result.status !== 'confirmed-by-user') process.exitCode = 1;
        } finally { input.close(); }
      }
    }
  }
}
