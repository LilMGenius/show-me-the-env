// The extension lists: GitHub CLI, VS Code and Chrome.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fromCommand, item, lines, manager, norm, readJson } from './list-program.mjs';

export const ghExtensionsList = {
  key: 'ghExtensions',
  owner: 'gh',
  items: (p) => (p.ghExtensions ?? []).map((x) => item('ghExtensions', x)),
  read: fromCommand(['gh', 'extension', 'list'], (t) => lines(t).map((l) => l.split('\t')[1]).filter(Boolean)),
  present: (e, r) => r.have.map(norm).includes(norm(e.item)),
  ...manager('gh-extension', (e) => ['gh', 'extension', 'install', e.item], { owner: 'gh', resource: (id) => 'config:gh-extension/' + id }),
  save: (ctx, { have }) => have,
};

export const vscodeExtensionsList = {
  key: 'vscodeExtensions',
  owner: 'vscode',
  items: (p) => (p.vscodeExtensions ?? []).map((x) => item('vscodeExtensions', x)),
  read: fromCommand(['code', '--list-extensions'], (t) => lines(t).map(norm)),
  present: (e, r) => r.have.includes(norm(e.item)),
  ...manager('vscode-extension', (e) => ['code', '--install-extension', e.item], { owner: 'vscode', resource: (id) => 'config:vscode-extension/' + norm(id) }),
  save: (ctx, { have }) => have,
};

// The extensions of the Chrome profile Chrome shows under a name, as "<id> <name>"; built-in and
// component ones (no manifest, or location 5 or 10) come with Chrome (Get-ChromeExtensionLines).
function readChrome(ctx, { profile: profileName, account } = {}, destination = false) {
  const env = ctx.env ?? process.env;
  const userData = ctx.platform === 'win32' ? path.join(env.LOCALAPPDATA ?? path.join(ctx.home, 'AppData', 'Local'), 'Google', 'Chrome', 'User Data') : ctx.platform === 'darwin' ? path.join(ctx.home, 'Library', 'Application Support', 'Google', 'Chrome') : path.join(ctx.home, '.config', 'google-chrome');
  const localState = path.join(userData, 'Local State');
  if (!existsSync(localState)) return { ok: false, reason: 'no Chrome user data at ' + userData };
  const profiles = readJson(localState).profile?.info_cache ?? {};
  const directories = Object.keys(profiles);
  const accountKey = typeof account === 'string' ? account.trim().toLowerCase() : '';
  const explicit = account !== undefined
    ? directories.filter((d) => accountKey && !profiles[d]?.is_signin_required &&
        typeof profiles[d]?.user_name === 'string' && profiles[d].user_name.trim().toLowerCase() === accountKey)
    : directories.filter((d) => profileName && profiles[d]?.name === profileName);
  // Only load may follow a renamed profile. Never save from a different account or expose its identity.
  const candidates = account !== undefined || explicit.length || !destination || !profileName ? explicit : directories.filter((d) => {
    const p = profiles[d];
    return p && !p.is_signin_required && (p.is_consented_primary_account === true || [p.gaia_id, p.user_name].some((v) => typeof v === 'string' && v.trim()));
  });
  if (candidates.length !== 1) return { ok: false, reason: account !== undefined
    ? 'cannot identify one signed-in Chrome profile, check chromeExtensions.account'
    : 'cannot identify one Chrome profile for ' + profileName + ', check chromeExtensions.profile' };
  const [dir] = candidates;
  if (!dir || /[\\/:]/.test(dir) || dir === '.' || dir === '..') return { ok: false, reason: 'invalid Chrome profile directory' };
  const settings = {};
  let read = false;
  for (const f of ['Preferences', 'Secure Preferences']) {
    const p = path.join(userData, dir, f);
    if (!existsSync(p)) continue;
    Object.assign(settings, readJson(p).extensions?.settings ?? {});
    read = true;
  }
  if (!read) return { ok: false, reason: 'no Chrome preferences for ' + dir };
  const chromeProfileMatch = account !== undefined ? 'account' : explicit.length ? 'name' : 'fallback';
  const note = chromeProfileMatch === 'account' ? 'in the Chrome profile matching the configured account'
    : chromeProfileMatch === 'name' ? 'in the Chrome profile ' + profileName : 'using the only signed-in Chrome profile (' + dir + ')';
  return { ok: true, note, chromeProfileMatch, have: Object.keys(settings).filter((id) => settings[id]?.manifest && ![5, 10].includes(settings[id].location)).map((id) => id + ' ' + String(settings[id].manifest.name).replace(/["\\]/g, '')) };
}

export const chromeExtensionsList = {
  key: 'chromeExtensions.list',
  // Chrome installs an extension only from the Web Store with a person's click.
  items: (p) => (p.chromeExtensions?.list ?? []).map((x) => item('chromeExtensions.list', x, { person: 'install ' + x.slice(x.indexOf(' ') + 1) + ' from https://chromewebstore.google.com/detail/' + x.split(' ')[0] })),
  read: async (ctx, p) => readChrome(ctx, p.chromeExtensions, true),
  saveRead: async (ctx, p) => readChrome(ctx, p.chromeExtensions),
  present: (e, r) => r.have.some((x) => x.split(' ')[0] === e.item.split(' ')[0]),
  operation: 'configure', resource: (id) => 'config:chrome-extension/' + id.split(' ')[0], permissions: [],
  save: (ctx, { have }) => have,
};
