// agenv secret: passwords automation needs, typed by a person once and kept in the account's own store on this computer (src/secret/).
//   set             asks in a window, tries the value where agenv can, and keeps it
//   list            the names kept here and when each was saved
//   check           whether one still opens here and, for the signing key, still signs
//   run             starts a program with the value on its standard input
//   remove          deletes one, after a preview and its digest
//   unlock          opens the commit signing key in gpg-agent, with nobody typing
//   install-unlock  runs unlock at each sign-in
// No word prints a value, and none leaves agenv except on a program's standard input: not as an argument, a variable, a file or a line here.
import { launchCommand, whichAll } from '../adapters.mjs';
import { digest } from '../canonical.mjs';
import { redactValue } from '../redact.mjs';
import { run } from '../runtime.mjs';
import { EXIT } from '../schema.mjs';
import { AskError, askWindow, checkRequest, readInput, wordsFor } from '../secret/ask.mjs';
import { heldFor, openKey, signer, SIGNING_KEY, SigningKeyError } from '../secret/signing-key.mjs';
import { forget, keep, open, recordOf, records, validName } from '../secret/store.mjs';
import { installUnlock, removeUnlock, TASK_NAME, UnlockTaskError } from '../secret/unlock-task.mjs';
import { vaultFor, VaultError } from '../secret/vault.mjs';
import { approveCommand, UsageError } from './context.mjs';

const USAGE = [
  'usage: agenv secret set <name> --caller <program> --what <whose password> --why <reason>',
  '       agenv secret set <name> --stdin',
  '       agenv secret list',
  '       agenv secret check <name>',
  '       agenv secret run <name> [--input-json <json with {secret}>] [--timeout <minutes>] -- <command>',
  '       agenv secret remove <name> [--approve <digest>]',
  '       agenv secret unlock',
  '       agenv secret install-unlock',
  'The name ' + SIGNING_KEY + ' is the passphrase of the key git signs commits with.',
].join('\n');
const VERBS = { set, list, check, run: runWith, remove, unlock, 'install-unlock': install };
const NAMELESS = new Set(['list', 'unlock', 'install-unlock']);
// The options each verb takes; one given to another verb is refused rather than ignored.
const TAKES = { set: ['stdin', 'caller', 'what', 'why'], run: ['input-json', 'timeout'], remove: ['approve'] };
const RUN_MINUTES = 60; // the default agenv run gives a command on another machine
const PLACEHOLDER = '{secret}';

const failed = (line, extra = {}) => ({ status: 'failed', exitCode: EXIT.failure, ...extra, lines: [line] });
const notKept = (name) => ({ status: 'needs-consent', exitCode: EXIT.userAction, name, lines: [name + ' is not kept on this computer; a person types it once: agenv secret set ' + name + ' --caller <program> --what <whose password> --why <reason>'] });

export async function secret(values, m) {
  const [verb = 'list', ...rest] = m.args ?? [];
  if (!Object.hasOwn(VERBS, verb)) throw new UsageError(USAGE);
  const name = NAMELESS.has(verb) ? undefined : rest.shift();
  if ((!NAMELESS.has(verb) && !name) || (rest.length && verb !== 'run')) throw new UsageError(USAGE);
  if (name !== undefined && !validName(name)) throw new UsageError('a secret is named with letters, digits and . _ : @ + - (at most 128, a letter or digit first)');
  for (const option of new Set(Object.values(TAKES).flat())) if (values[option] !== undefined && !(TAKES[verb] ?? []).includes(option)) throw new UsageError('--' + option + ' does not belong to agenv secret ' + verb + '\n' + USAGE);
  const ctx = { ...m.ctx, env: m.env, platform: m.platform, home: m.home, stateRoot: m.stateRoot };
  try { return await VERBS[verb](values, ctx, name, rest); }
  catch (e) {
    if (![AskError, VaultError, SigningKeyError, UnlockTaskError].some((known) => e instanceof known)) throw e;
    return { ...failed(e.message, { error: e.message }), exitCode: e.exitCode ?? EXIT.failure };
  }
}

async function set(values, ctx, name) {
  const request = values.stdin ? null : { caller: values.caller, what: values.what, why: values.why };
  if (request) checkRequest(request);
  // What would stop the value from being kept is found before a person is asked to type it.
  const vault = vaultFor(ctx.platform);
  await vault.ready(ctx, name);
  const key = name === SIGNING_KEY ? await signer(ctx) : null;
  const words = request ? ctx.words ?? wordsFor() : wordsFor('en');
  let error;
  let last;
  for (;;) {
    const value = request ? await askWindow(ctx, { ...request, error }) : await readInput(ctx.input);
    if (value === null) return { status: 'needs-consent', exitCode: EXIT.userAction, name, lines: ['the window was closed, so nothing was saved'] };
    const verdict = await judge(ctx, { key, value, words, asksAgain: Boolean(request) && !last?.equals(value) });
    if (!verdict.refused) {
      const { savedAt } = await keep(ctx, name, value);
      return { status: 'changed', exitCode: EXIT.ok, name, savedAt, verified: verdict.verified, lines: ['kept ' + name + ' in ' + vault.label + ', for this account on this computer only', ...verdict.notes, ...(key ? ['to open it at each sign-in run: agenv secret install-unlock'] : [])] };
    }
    if (!request) return failed('nothing was saved: ' + verdict.refused, { name });
    error = verdict.refused;
    last = value;
  }
}

// Whether a value may be kept, or the reason a person reads for typing it again. Only the signing key can be tried; any other value with
// characters outside ASCII, which an input method left on produces, is asked for a second time instead.
async function judge(ctx, { key, value, words, asksAgain }) {
  if (!value.length) return { refused: words.empty };
  const foreign = /[^\x20-\x7e]/.test(value.toString('utf8'));
  if (key) {
    const r = await openKey(ctx, key, value);
    if (!r.ok) return { refused: [r.wrong ? words.wrong : r.reason, foreign && words.ascii].filter(Boolean).join(' ') };
    return { verified: true, notes: ['verified: it opened the key and signed'] };
  }
  if (foreign && asksAgain) return { refused: words.ascii + ' ' + words.again };
  return { verified: false, notes: ['not verified: agenv has no way to try this value, only that it was kept and opens again', ...(foreign ? ['it holds characters outside ASCII'] : [])] };
}

async function list(values, ctx) {
  const kept = records(ctx.stateRoot).map(({ name, savedAt }) => ({ name, savedAt }));
  return { status: 'satisfied', exitCode: EXIT.ok, secrets: kept, lines: kept.length ? kept.map((r) => r.name + '  saved ' + r.savedAt) : ['no secret is kept on this computer'] };
}

async function check(values, ctx, name) {
  const record = recordOf(ctx, name);
  if (!record) return notKept(name);
  const value = await open(ctx, record);
  if (name !== SIGNING_KEY) return { status: 'satisfied', exitCode: EXIT.ok, name, verified: false, lines: [name + ' opens on this computer', 'not verified: agenv has no way to try this value'] };
  const r = await openKey(ctx, await signer(ctx), value);
  return r.ok ? { status: 'satisfied', exitCode: EXIT.ok, name, verified: true, lines: [name + ' opens on this computer', 'verified: it opened the key and signed'] } : failed(name + ' opens on this computer, but the key refuses it: ' + r.reason, { name, verified: false });
}

async function unlock(values, ctx) {
  const record = recordOf(ctx, SIGNING_KEY);
  const key = await signer(ctx);
  if (key.open) return { status: 'satisfied', exitCode: EXIT.ok, name: SIGNING_KEY, lines: ['the signing key is already open'] };
  if (!record) return notKept(SIGNING_KEY);
  const r = await openKey(ctx, key, await open(ctx, record));
  if (!r.ok) return failed('the signing key stays locked: ' + r.reason, { name: SIGNING_KEY });
  if (!r.held) return failed('the passphrase is right, but gpg-agent did not keep it; default-cache-ttl or max-cache-ttl in gpg-agent.conf may be 0', { name: SIGNING_KEY });
  return { status: 'changed', exitCode: EXIT.ok, name: SIGNING_KEY, lines: ['opened the signing key', ...(await holding(ctx, key.gpg))] };
}

async function holding(ctx, gpg) {
  const held = await heldFor(ctx, gpg);
  return held ? ['gpg-agent forgets it ' + held.idle + ' s after its last use and ' + held.most + ' s after now at the latest (default-cache-ttl, max-cache-ttl); agenv secret unlock opens it again'] : [];
}

async function install(values, ctx) {
  if (!recordOf(ctx, SIGNING_KEY)) return notKept(SIGNING_KEY);
  const written = await installUnlock(ctx);
  return { status: written ? 'changed' : 'satisfied', exitCode: EXIT.ok, task: TASK_NAME, lines: [TASK_NAME + (written ? ' opens the signing key at each sign-in from now on' : ' already opens the signing key at each sign-in'), ...(await holding(ctx, (await signer(ctx)).gpg))] };
}

async function remove(values, ctx, name) {
  const record = recordOf(ctx, name);
  if (!record) return { status: 'satisfied', exitCode: EXIT.ok, name, lines: [name + ' is not kept on this computer'] };
  const preview = { name, savedAt: record.savedAt };
  preview.digest = digest({ action: 'secret-remove', ...preview });
  const next = approveCommand(['secret', 'remove', name], values, ['state-root'], preview.digest);
  if (values.approve !== preview.digest) return { status: 'needs-consent', exitCode: EXIT.userAction, preview, next: next.argv, lines: [...(values.approve === undefined ? [] : [values.approve + ' is not the digest of this preview, so nothing changed']), 'delete ' + name + ', saved ' + record.savedAt + '; only a person typing it brings it back', 'to delete it run: ' + next.line] };
  const unregistered = name === SIGNING_KEY && (await removeUnlock(ctx));
  await forget(ctx, name);
  return { status: 'changed', exitCode: EXIT.ok, name, lines: ['deleted ' + name, ...(unregistered ? ['unregistered ' + TASK_NAME] : [])] };
}

// The JSON a program reads, with the value in each string that holds the placeholder; parsing first keeps any character of it intact.
function filled(json, value) {
  let parsed;
  try { parsed = JSON.parse(json); } catch (e) { throw new UsageError('--input-json is not JSON: ' + e.message); }
  let places = 0;
  const walk = (v) => {
    if (typeof v === 'string') return v.replaceAll(PLACEHOLDER, () => { places++; return value; });
    if (Array.isArray(v)) return v.map(walk);
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
  };
  const out = JSON.stringify(walk(parsed));
  if (!places) throw new UsageError('--input-json holds no ' + PLACEHOLDER + ', so the program would never get the value');
  return out;
}

async function runWith(values, ctx, name, command) {
  if (!command.length) throw new UsageError(USAGE);
  const minutes = Number(values.timeout ?? RUN_MINUTES);
  if (!(minutes > 0)) throw new UsageError('--timeout takes a number of minutes above 0');
  const record = recordOf(ctx, name);
  if (!record) return notKept(name);
  const [file] = /[\\/]/.test(command[0]) ? [command[0]] : await whichAll(command[0], ctx);
  if (!file) throw new UsageError(command[0] + ' is not on PATH');
  const launch = await launchCommand(file, command.slice(1), ctx);
  if (launch.ambiguity) throw new UsageError(command[0] + ' is a batch file agenv does not start; name the program it runs');
  const value = (await open(ctx, record)).toString('utf8');
  const input = values['input-json'] === undefined ? value : filled(values['input-json'], value);
  const r = await (ctx.exec ?? run)({ executable: launch.executable, args: launch.args, env: ctx.env, input, timeoutMs: Math.ceil(minutes * 60_000) });
  const [stdout, stderr] = [r.stdout, r.stderr].map((s) => redactValue(s.text, value).trimEnd());
  const lines = [stdout, stderr, ...(r.exit === null ? [command[0] + ' did not finish: ' + r.error] : [])].filter(Boolean);
  return { status: r.status, exitCode: r.exit ?? EXIT.failure, name, stdout, stderr, lines };
}
