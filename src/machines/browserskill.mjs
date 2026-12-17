// BrowserSkill on a machine the kit sets up: the command line at one pinned version from the project's own installer, its daemon as a
// per-user task that outlives the session that set it up, a desktop shortcut for the one step only the owner can do (the browser
// extension), and a read-back. The pinned version, installer address, port and names are written once, in manifest.json
// (machineKit.browserSkill); the steps are the PowerShell files in browserskill/, run on the machine over the same hop as a spec reading.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../runtime.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MARKER = '@@agenv-bsk ';
// Seconds the read-back waits for the daemon to answer after its task starts, one try a second: chosen, not measured; a daemon that
// needs longer than this on an idle machine is one the owner should look at.
const DAEMON_WAIT_TRIES = 20;

export function browserSkillKit() {
  return JSON.parse(readFileSync(path.join(HERE, '..', '..', 'manifest.json'), 'utf8')).machineKit.browserSkill;
}

const part = (name) => readFileSync(path.join(HERE, 'browserskill', name + '.ps1'), 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
const fill = (text, values) => Object.entries(values).reduce((acc, [token, value]) => acc.split('__' + token + '__').join(String(value)), text);

// The steps in the order they run. `needed` is false for a step whose failure leaves the machine usable (the shortcut).
export function browserSkillSteps(kit) {
  const extension = new URL(kit.extensionStoreUrl).pathname.split('/').filter(Boolean).at(-1);
  const values = { VERSION: kit.version, INSTALLER: kit.installerUrl, TASK: kit.taskName, PORT: kit.daemonPort, TRIES: DAEMON_WAIT_TRIES, STORE: kit.extensionStoreUrl, SHORTCUT: kit.shortcutName, EXTENSION: extension };
  return [
    { name: 'install', words: 'the command line at version ' + kit.version, needed: true },
    { name: 'daemon', words: 'the daemon as a task of this user', needed: true },
    { name: 'shortcut', words: 'a desktop shortcut to the extension page', needed: false },
    { name: 'check', words: 'the daemon answering with that version', needed: true },
    { name: 'profiles', words: 'checking BrowserSkill in the agent Chrome profiles', needed: true },
    { name: 'live', words: 'controlling a page in each connected Chrome browser', needed: true },
  ].map((s) => ({ ...s, script: fill(part(s.name), values) }));
}

const profileStatus = new Map(Object.entries({
  enabled: 'BrowserSkill is installed and enabled.',
  disabled: 'BrowserSkill is disabled.',
  missing: 'BrowserSkill is not installed.',
  blocked: 'Chrome has blocklisted BrowserSkill.',
  'missing-profile': 'Chrome profile directory not found.',
  unverified: 'could not verify whether BrowserSkill is installed and enabled.',
}));
const label = ({ name, directory }) => typeof name === 'string' && name.trim() && name !== directory
  ? name.replace(/[\r\n\t]/g, ' ') + ' (' + directory + ')' : directory;

const installClick = (kit) => 'click "Add to Chrome" at ' + kit.extensionStoreUrl;
export const ownerStep = (kit) => 'In each Chrome profile reported as missing BrowserSkill, ' + installClick(kit) + '.';

function reportProfiles(kit, browsers, profiles, lines) {
  const names = (state) => profiles.filter((profile) => profile.status === state).map(label);
  const missing = names('missing');
  const disabled = names('disabled');
  const actions = [];
  if (missing.length) actions.push('in ' + missing.join(', ') + ', ' + installClick(kit));
  if (disabled.length) actions.push('in ' + disabled.join(', ') + ', turn on BrowserSkill at chrome://extensions');
  const next = actions.length ? 'In Chrome: ' + actions.join('; ') + '.' : null;
  const failed = profiles.some(({ status }) => ['unverified', 'blocked', 'missing-profile'].includes(status));
  return {
    ok: !failed && !next, needsAction: !failed && Boolean(next), browsers, profiles, next,
    lines: [
      ...lines, ...profiles.map((profile) => label(profile) + ': ' + profileStatus.get(profile.status)),
      ...(browsers === 0 ? ['No browser is currently connected to the daemon.'] : []),
      ...(next ? [next] : []),
    ],
  };
}

// command(script) -> { executable, args } that runs a script in PowerShell on the machine (transport.powershellCommand).
export async function setUpBrowserSkill({ kit = browserSkillKit(), command, timeoutMs = 300_000 }) {
  const lines = [];
  let browsers = null;
  let profiles = null;
  for (const s of browserSkillSteps(kit)) {
    if (s.name === 'live' && profiles && !reportProfiles(kit, browsers, profiles, []).ok) break;
    const r = await run({ ...(await command(s.script)), timeoutMs });
    const said = r.stdout.text.split(/\r?\n/).filter((l) => l.startsWith(MARKER)).map((l) => l.slice(MARKER.length));
    if (r.exit !== 0 || r.error) {
      const why = (r.stdout.text.trim() || r.stderr.text.trim()).split(/\r?\n/).at(-1)?.slice(0, 200) || r.error || 'exit ' + r.exit;
      if (s.needed) {
        const error = 'Stopped at ' + s.words + ': ' + why;
        return { ok: false, browsers, error, lines: [...lines, error] };
      }
      lines.push('Skipped ' + s.words + ' (' + why + ').');
      continue;
    }
    if (s.name === 'profiles') {
      const receipt = said.find((l) => l.startsWith('profiles '))?.slice(9);
      try { if (receipt) profiles = JSON.parse(Buffer.from(receipt, 'base64').toString('utf8')); } catch { profiles = null; }
      if (!Array.isArray(profiles) || !profiles.length || !profiles.every((p) => typeof p?.directory === 'string' && profileStatus.has(p.status))) {
        const error = 'Could not read the BrowserSkill extension check from the target machine.';
        return { ok: false, browsers, error, lines: [...lines, error] };
      }
      continue;
    }
    if (s.name === 'live') {
      const receipt = said.find((line) => /^page (offline|ready [1-9]\d*)$/.test(line));
      if (!receipt) {
        const error = 'Could not read the BrowserSkill page check from the target machine.';
        return { ok: false, browsers, profiles, error, lines: [...lines, error] };
      }
      lines.push(receipt === 'page offline'
        ? 'Live BrowserSkill page check deferred until Chrome connects.'
        : 'BrowserSkill controlled the loopback page in ' + receipt.slice(11) + ' connected Chrome browser(s).');
      continue;
    }
    lines.push('Done: ' + s.words + (said.length ? ' (' + said.join('; ') + ')' : '') + '.');
    if (s.name === 'check') browsers = JSON.parse(said.find((l) => l.startsWith('status '))?.slice(7) ?? '{}').browsers ?? null;
  }
  return reportProfiles(kit, browsers, profiles, lines);
}
