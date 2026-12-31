// Which hooks of the installed Codex plugins one event starts, chosen as Codex chooses them. Everything is read again for
// each event, so a plugin's update is followed the next time a hook runs.
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readJson, readText } from './env.mjs';
import { compareVersions } from './versions.mjs';
import { declarationHash, eventLabel, hookTimeout, readApprovals } from './dispatch-trust.mjs';

// What each event's matcher is compared with (codex-rs/hooks/src/events/*.rs), the tool aliases included
// (codex-rs/core/src/tools/hook_names.rs).
const ALIASES = { apply_patch: ['Write', 'Edit'], spawn_agent: ['Agent'] };
const MATCHED_BY = {
  PreToolUse: 'tool_name', PostToolUse: 'tool_name', PermissionRequest: 'tool_name', SessionStart: 'source',
  SubagentStart: 'agent_type', SubagentStop: 'agent_type', PreCompact: 'trigger', PostCompact: 'trigger',
};
// Hooks of these events can refuse a call, so one that fails refuses it, unless its file says that it only advises.
const CAN_REFUSE = new Set(['PreToolUse', 'PermissionRequest']);
const ONLY_ADVISES = /(?:recommending|advising|announcing|attaching|tracking|allowing)/;
// A guard cut off at its limit refuses a call that nothing was wrong with. On 2026-12-25 a stalled machine took up to 20.6 s for
// guards that need 0.1 s, against limits of 10 and 15 s, so a guard gets about three times that, half of what Codex gives the event.
const GUARD_SECONDS = 60;
// A hook that only advises loses its advice when it is cut off, and says so in the session. That day a full processor held one with a
// 5 s limit that needs 0.1 s, and omo's rules hook needed 14.9 s for a 505 MB transcript, so the others get twice that.
const ADVICE_SECONDS = 30;

export function matches(matcher, inputs) {
  if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true;
  if (/^[A-Za-z0-9_|]+$/.test(matcher)) return matcher.split('|').some((name) => inputs.includes(name));
  const pattern = new RegExp(matcher);
  return inputs.some((input) => pattern.test(input));
}

const matcherInputs = (event, input) => {
  const value = input[MATCHED_BY[event]];
  return typeof value === 'string' ? [value, ...(MATCHED_BY[event] === 'tool_name' ? ALIASES[value] ?? [] : [])] : [];
};

// The version directory Codex loads: `local`, else the highest version that carries a manifest.
function loadedRoot(base) {
  if (!existsSync(base)) return null;
  const versions = readdirSync(base).filter((name) => existsSync(join(base, name, '.codex-plugin/plugin.json')));
  if (versions.includes('local')) return join(base, 'local');
  const highest = versions.sort(compareVersions).at(-1);
  return highest ? join(base, highest) : null;
}

const enabledPlugins = (toml) => [...toml.matchAll(/^\[plugins\."([^"@]+)@([^"]+)"\]\r?\n((?:(?!\[).*(?:\r?\n|$))*)/gm)]
  .filter(([, , , body]) => /^\s*enabled\s*=\s*true\b/m.test(body)).map(([, name, market]) => ({ name, market }));

function* hooksIn(file, keySource, more) {
  const read = readJson(file);
  if (!read.ok) return;
  for (const [event, groups] of Object.entries(read.data.hooks ?? {})) {
    for (const [g, group] of groups.entries()) {
      for (const [h, hook] of (group.hooks ?? []).entries()) yield { ...more, key: [keySource, eventLabel(event), g, h].join(':'), event, matcher: group.matcher, hook };
    }
  }
}

// Every hook the person's own hooks.json and each enabled plugin declare, in Codex's order, with the key Codex knows it by.
export function* declaredHooks(codexHome, toml) {
  const own = join(codexHome, 'hooks.json');
  yield* hooksIn(own, own, { id: 'hooks.json', source: 'hooks.json' });
  for (const { name, market } of enabledPlugins(toml)) {
    const root = loadedRoot(join(codexHome, 'plugins/cache', market, name));
    const manifest = root && readJson(join(root, '.codex-plugin/plugin.json'));
    if (!manifest?.ok) continue;
    for (const file of [manifest.data.hooks ?? []].flat()) {
      if (typeof file !== 'string') continue;
      const source = file.replace(/^\.\//, '');
      const id = name + '@' + market;
      yield* hooksIn(resolve(root, file), id + ':' + source, { id, name, market, root, source });
    }
  }
}

// switchedOff: the keys agenv itself switched off in Codex so that it can start those hooks. A hook that is on in Codex is
// Codex's to run, whatever the record says, and one that a person switched off is not in the record.
function* wantedHooks({ codexHome, event, input, switchedOff }, toml) {
  const inputs = matcherInputs(event, input);
  const approvals = readApprovals(toml);
  for (const declared of declaredHooks(codexHome, toml)) {
    if (declared.event !== event || declared.hook.type !== 'command' || !switchedOff.has(declared.key) || approvals.get(declared.key)?.enabled !== false) continue;
    if (!MATCHED_BY[event] || matches(declared.matcher, inputs)) yield declared;
  }
}

export const readConfig = (codexHome) => readText(join(codexHome, 'config.toml'));

// The plugin folders whose files planHooks will ask about.
export const rootsFor = (wanted) => [...new Set([...wantedHooks(wanted, readConfig(wanted.codexHome))].flatMap(({ root }) => root ?? []))];

export function planHooks({ verify, ...wanted }) {
  const { event } = wanted;
  const toml = readConfig(wanted.codexHome);
  const approvals = readApprovals(toml);
  const run = [];
  const skipped = [];
  for (const declared of wantedHooks(wanted, toml)) {
    const { key, id, root, hook } = declared;
    const name = root ? id + ' ' + declared.source.split('/').pop().replace(/\.json$/, '') : 'hooks.json ' + (hook.statusMessage ?? key.split(':').slice(-3).join(' '));
    const approval = approvals.get(key);
    const guard = CAN_REFUSE.has(event) && !ONLY_ADVISES.test(declared.source);
    const limit = hookTimeout(event, hook.timeout);
    const skip = (reason) => skipped.push({ key, id, name, reason });
    if (!approval?.trusted_hash) skip('not approved yet');
    else if (approval.trusted_hash !== declarationHash(event, declared.matcher, hook)) skip('its declaration changed since it was approved');
    else if (root && approval.trusted_content_hash !== verify(root)) skip('the files of ' + id + ' changed since it was approved');
    else run.push({ key, name, plugin: declared.name, market: declared.market, root, timeout: Math.max(limit, guard ? GUARD_SECONDS : ADVICE_SECONDS), command: hook.commandWindows ?? hook.command_windows ?? hook.command, guard });
  }
  return { run, skipped };
}
