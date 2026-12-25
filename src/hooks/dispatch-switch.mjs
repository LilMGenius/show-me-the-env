// Switches Codex's own hook runs over to agenv's dispatcher and back. The order keeps every guard asked at each moment: the
// dispatcher is declared, a person approves it in /hooks, its server answers a real call, and only then are the hooks it can
// run switched off in Codex. When any of that stops holding, the hooks go back to Codex. This module writes one thing about
// another hook, whether it is on, and never an approval (CASE-33).
//
// A hook whose approval lapsed (an update, or a program that wrote over it) stays off in Codex and on this record. Codex would
// start it, read the plugin's whole folder and then fail it, on every event; the dispatcher skips it with one line instead, and
// runs it again as soon as a person approves it in /hooks, which approves a hook that is off as well.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readJson } from './env.mjs';
import { dispatchGroups, isDispatchHook, SERVER_NAME } from './dispatch-groups.mjs';
import { declaredHooks, readConfig } from './dispatch-plan.mjs';

const recordFile = (codexHome) => join(codexHome, 'agenv-hooks/dispatch.json');

export function readRecord(codexHome) {
  const read = readJson(recordFile(codexHome));
  return read.ok ? read.data : null;
}

function replaceFile(file, body) {
  mkdirSync(dirname(file), { recursive: true });
  const next = file + '.' + process.pid + '.tmp';
  writeFileSync(next, body);
  renameSync(next, file);
}

function putServer(source, serverFile) {
  const wanted = readFileSync(source);
  if (!existsSync(serverFile) || !readFileSync(serverFile).equals(wanted)) replaceFile(serverFile, wanted);
}

// Changes the person's hooks.json through `edit`, and writes it only when that changed something.
function editHooksFile(codexHome, edit) {
  const file = join(codexHome, 'hooks.json');
  const read = existsSync(file) ? readJson(file) : { ok: true, data: {} };
  if (!read.ok) throw new Error('cannot read ' + file + ', so it stays as it is');
  const before = JSON.stringify(read.data);
  read.data.hooks ??= {};
  edit(read.data.hooks);
  if (JSON.stringify(read.data) !== before) replaceFile(file, JSON.stringify(read.data, null, 2) + '\n');
}

const isOwnGroup = (group) => (group.hooks ?? []).some(isDispatchHook);

const declare = (hooks) => {
  for (const [event, group] of Object.entries(dispatchGroups())) {
    const groups = (hooks[event] ??= []);
    const at = groups.findIndex(isOwnGroup);
    if (at < 0) groups.push(group);
    else if (JSON.stringify(groups[at]) !== JSON.stringify(group)) groups[at] = group;
  }
};

const undeclare = (hooks) => {
  for (const event of Object.keys(hooks)) {
    hooks[event] = hooks[event].filter((group) => !isOwnGroup(group));
    if (!hooks[event].length) delete hooks[event];
  }
};

const write = (codex, edits) => codex.request('config/batchWrite', { edits, reloadUserConfig: true });
const switchHooks = (codex, keys, enabled) => (keys.length
  ? write(codex, [{ keyPath: 'hooks.state', mergeStrategy: 'upsert', value: Object.fromEntries(keys.map((key) => [key, { enabled }])) }])
  : undefined);

async function putServerEntry(codex, { codexHome, serverFile }) {
  // With the version named, Codex waits the whole limit for a server that starts late. Without it, a first answer after 10 s makes
  // Codex kill the server and start another, and a full processor does not end it within the 1 s allowed: on 2026-12-25 that left 8
  // of 12 new sessions with no hook server, and so with every command refused.
  const wanted = { command: process.execPath, args: [serverFile, codexHome], startup_timeout_sec: 120, env: { CODEX_MCP_PROTOCOL_VERSION: '2026-07-28' } };
  const { config } = await codex.request('config/read', {});
  const current = config.mcp_servers?.[SERVER_NAME];
  if (current && Object.entries(wanted).every(([name, value]) => JSON.stringify(current[name]) === JSON.stringify(value))) return;
  await write(codex, [{ keyPath: 'mcp_servers.' + SERVER_NAME, mergeStrategy: 'replace', value: wanted }]);
}

// Brings Codex to the state the dispatcher needs, from any state. `answers` starts the installed server and asks it one call.
export async function syncDispatch({ codexHome, source, serverFile, codex, answers }) {
  const taken = readRecord(codexHome)?.switchedOff ?? [];
  const keep = (switchedOff) => replaceFile(recordFile(codexHome), JSON.stringify({ switchedOff }, null, 2) + '\n');
  putServer(source, serverFile);
  editHooksFile(codexHome, declare);
  await putServerEntry(codex, { codexHome, serverFile });
  keep(taken);

  const { data } = await codex.request('hooks/list', { cwds: [codexHome] });
  const hooks = data[0].hooks;
  const own = hooks.filter((hook) => hook.server === SERVER_NAME);
  const unapproved = own.filter((hook) => hook.trustStatus !== 'trusted' || !hook.enabled);
  const ready = own.length === Object.keys(dispatchGroups()).length && !unapproved.length && await answers(serverFile, codexHome);

  const runnable = new Set([...declaredHooks(codexHome, readConfig(codexHome))].map(({ key }) => key));
  // Codex never starts a hook that no one ever approved, so that one is left as it is until it is.
  const take = ready ? hooks.filter((hook) => hook.handlerType === 'command' && !hook.async && runnable.has(hook.key)
    && (taken.includes(hook.key) || (hook.enabled && hook.trustStatus !== 'untrusted'))) : [];
  const lapsed = take.filter((hook) => hook.trustStatus !== 'trusted').length;
  const keys = take.map(({ key }) => key);
  const back = taken.filter((key) => !keys.includes(key));
  const on = new Set(hooks.filter((hook) => hook.enabled).map(({ key }) => key));

  // The record goes first, so a run cut off here leaves hooks that are recorded and still on, which Codex runs.
  keep([...new Set([...taken, ...keys])]);
  await switchHooks(codex, keys.filter((key) => on.has(key)), false);
  await switchHooks(codex, back, true);
  keep(keys);

  if (ready) return { state: 'on', lines: ['agenv runs ' + (keys.length - lapsed) + ' hooks for Codex' + (lapsed ? '; ' + lapsed + ' are skipped until they are approved again in /hooks (press t)' : '')] };
  return { state: 'waiting', lines: [unapproved.length || own.length === 0
    ? 'open /hooks in Codex and approve the ' + (unapproved.length || Object.keys(dispatchGroups()).length) + ' hooks named "agenv: running plugin hooks"; until then Codex runs every hook itself'
    : 'the hook server did not answer, so Codex runs every hook itself'] };
}

export async function turnOffDispatch({ codexHome, codex }) {
  const taken = readRecord(codexHome)?.switchedOff ?? [];
  await switchHooks(codex, taken, true);
  editHooksFile(codexHome, undeclare);
  await write(codex, [{ keyPath: 'mcp_servers.' + SERVER_NAME, mergeStrategy: 'replace', value: null }]);
  rmSync(recordFile(codexHome), { force: true });
  return { state: 'off', lines: [taken.length + ' hooks are back with Codex'] };
}
