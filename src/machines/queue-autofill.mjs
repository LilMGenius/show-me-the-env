import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { run } from '../runtime.mjs';
import { classify, workKinds } from './work-kinds.mjs';
import { coolingDown, family } from './model-pick.mjs';
import { ledgerKey, parseQueue, updateQueue } from './queue-rows.mjs';

export async function requestCandidates(command, home, request) {
  const [program, ...args] = command.map((arg) => arg.replace(/^~(?=[\\/])/, home));
  const result = await run({ executable: program === 'node' ? process.execPath : program, args, input: JSON.stringify(request) });
  if (result.exit !== 0) throw Error(result.stderr.text.trim() || 'selector ' + (result.timedOut ? 'timed out' : 'exited ' + (result.exit ?? result.error)));
  const { candidates } = JSON.parse(result.stdout.text);
  if (!Array.isArray(candidates)) throw Error('selector must return a candidates array');
  return candidates;
}

// The model a row would carry, or its whenThrottled replacement while that model cools down. pick() refuses a pinned model outside the
// row's kind unless it is a legacy pin (opus or sonnet on a row with no explicit kind), so a Claude replacement the kind does not list
// is written without the kind field (classify reads the same title and files, so the kind is the same, only no longer explicit); a GPT or
// Grok replacement the kind does not list is not written, and the row keeps its model and waits for the cooldown as pick() holds it.
function modelFor(title, files, { whenThrottled = {}, throttled = {}, throttledScopes = {}, now = Date.now() } = {}) {
  const { kind } = classify({ title, files });
  const work = workKinds.find((row) => row.kind === kind);
  const route = work.routes[0];
  const clerical = route === 'xai/grok-4.7';
  const named = route === 'fable' || route === 'opus' ? route : clerical ? route : 'gpt-6.2-sol';
  const row = route === 'fable' || route === 'opus'
    ? { kind, model: route, effort: work.effort, modelPinned: true, visual: route === 'fable' }
    : { kind, model: named, effort: clerical ? 'xhigh' : 'high', modelPinned: true, visual: false };
  const marks = { throttled, throttledScopes, now };
  const next = (id) => {
    const key = Object.keys(whenThrottled).find((k) => k === id || family(k) === family(id));
    return key === undefined ? null : whenThrottled[key];
  };
  const seen = new Set([family(named)]);
  let model = named;
  while (coolingDown(model, {}, marks)) {
    const to = next(model);
    if (!to || seen.has(family(to))) return row;
    seen.add(family(to));
    model = family(to);
  }
  if (model === named) return row;
  if (work.routes.some((r) => family(r) === model)) return { ...row, model, effort: model === 'xai/grok-4.7' ? 'xhigh' : 'high', visual: false, modelBeforeThrottle: named };
  if (!['opus', 'sonnet'].includes(model)) return row;
  const { kind: _explicit, ...rest } = row;
  return { ...rest, model, effort: 'high', visual: false, modelBeforeThrottle: named };
}

const validFile = (file) => typeof file === 'string' && file && !path.isAbsolute(file) && !/[:\\]/.test(file) && !file.split('/').includes('..');

const generated = (u) => u?.startNow === 'autofill';
export const staleAutofill = (u, answer) => generated(u) && answer?.unresolved ? 'no open ledger entry answers to ' + answer.unresolved : null;

// Only load the optional ledger integration when autofill needs it; reuse the dispatch brief's reader, not its dispatch faults.
async function ledgerReader(fleet, home) {
  const configured = [fleet.preflight?.command, ...(fleet.preflight?.also ?? [])]
    .map((args) => args?.[1]).find((file) => file && path.basename(file) === 'brief.mjs');
  const scripts = [configured && path.dirname(configured.replace(/^~(?=[\\/])/, home)),
    ...['.agents', '.claude'].map((dir) => path.join(home, dir, 'skills', 'todo-split', 'scripts'))]
    .find((dir) => dir && fs.existsSync(path.join(dir, 'brief.mjs')) && fs.existsSync(path.join(dir, 'lib', 'surface.mjs')));
  if (!scripts) return null;
  const load = (file) => import(pathToFileURL(path.resolve(scripts, file)).href);
  const ownerReader = '../../session-defrag/scripts/lib/ledgers.mjs';
  const [{ ledgerUnitsFor }, { openUnits }, { ledgerRepos }, carriers] = await Promise.all([
    load('brief.mjs'), load('lib/surface.mjs'), load('lib/form.mjs'),
    fs.existsSync(path.resolve(scripts, ownerReader)) ? load(ownerReader) : null,
  ]);
  return () => ({ entries: openUnits(ledgerRepos(fleet.workspace)), ledgerUnitsFor, carrierOf: carriers?.carrierOf });
}

export function autofillClaimContext({ fleet, home, now }) {
  let reader, ledger;
  return { now, resultsDir: fleet.resultsDir, async readLedger(refresh = false) {
    reader ??= ledgerReader(fleet, home);
    if (refresh || ledger === undefined) ledger = (await reader)?.() ?? null;
    return ledger;
  } };
}

// An ended claim lapses after six hours, rounding up the measured 5.4-hour longest landing wait among 38 branches in todo-split's landing audit.
const LANDING_WAIT_MS = 6 * 3_600_000;
const open = (entry) => entry.status === '진행' || entry.status === '보류';
const tokens = (text) => String(text ?? '').toLowerCase().match(/[\w-]+(?:\.[\w-]+)*/g) ?? [];
const entryRef = (entry) => `${entry.repo} ${entry.file} ${entry.id ?? '"' + entry.title + '"'}`;
const disposition = /^[ \t]*(?:[-#]+[ \t]+)?(?:\*\*)?(?:(?:(?:verdict|판정)\s*:\s*)?(?:landed\b|dropped\b|착륙 완료(?=\s|[.:*]|$)|기각(?=\s|[.:*]|$))|(?:verdict|판정)\s*:\s*(?:land|drop)\b)/im;
const lineDisposition = /(?:^|\s)([\w.-]+)(?:\s+판정\s*:?\s*(?:land(?:ed)?|drop(?:ped)?)\b|:\s*(?:landed|dropped)\b)/gi;

function hasVerdict(resultsDir, name) {
  if (!/^[a-z\d][a-z\d-]*$/.test(name ?? '')) return false;
  try { return disposition.test(fs.readFileSync(path.join(resultsDir, name, 'VERDICT.md'), 'utf8')); }
  catch (e) { if (e instanceof Error && e.code === 'ENOENT') return false; throw e; }
}

function ledgerClaims(units, state, { ledger, now, resultsDir }) {
  const refs = new Map(), byEntry = new Map(), named = new Map();
  const entriesOf = (key) => ledger?.ledgerUnitsFor(key, ledger.entries).entries.filter(open) ?? [];
  const occupy = (entry, id) => {
    if (!byEntry.has(entry)) byEntry.set(entry, id);
    if (!refs.has(entryRef(entry))) refs.set(entryRef(entry), id);
  };
  const claim = (key, id) => {
    if (!refs.has(key)) refs.set(key, id);
    for (const entry of entriesOf(key)) occupy(entry, id);
  };
  for (const u of units) {
    if (!u?.id) continue;
    const launch = state.launched[u.id];
    const ended = Boolean(launch?.ended);
    const key = ledgerKey(u);
    if (key && (!ended || (generated(u) && (state.hold?.includes(u.id) || state.skip?.includes(u.id))))) claim(key, u.id);
    const session = launch?.name ?? u.name;
    if (ended && (!(now - Date.parse(launch.ended) < LANDING_WAIT_MS) || hasVerdict(resultsDir, session))) continue;
    const names = [u.id, u.name, session].filter(Boolean).map((name) => name.toLowerCase());
    const decided = (entry) => [...entry.text.matchAll(lineDisposition)].some((m) => names.includes(m[1].toLowerCase()));
    for (const name of names) named.set(name, { id: u.id, ended, decided });
    if (!key || !ended || generated(u)) continue;
    if (!ledger) claim(key, u.id);
    else for (const entry of entriesOf(key)) if (!decided(entry)) occupy(entry, u.id);
  }
  if (ledger?.carrierOf && named.size) for (const entry of ledger.entries.filter(open)) {
    const owner = tokens(ledger.carrierOf(entry.text).said).map((name) => named.get(name))
      .find((row) => row && (!row.ended || !row.decided(entry)));
    if (owner) occupy(entry, owner.id);
  }
  return { claim, keys: () => refs.keys(), owner: (key) => refs.get(key) ?? entriesOf(key).map((entry) => byEntry.get(entry)).find(Boolean) };
}

export async function filterPendingAutofill({ units, waiting, state, preflightOf, claimsContext }) {
  if (!waiting.some((u) => generated(u) && ledgerKey(u))) return new Map();
  // Started work and operator rows take priority over pending generated rows, even if queued later.
  const ledger = await claimsContext.readLedger();
  const claims = ledgerClaims(units.filter((u) => !generated(u) || state.launched[u.id]), state, { ...claimsContext, ledger });
  const filtered = new Map();
  for (const u of waiting) {
    if (!generated(u)) continue;
    const key = ledgerKey(u);
    if (!key) continue;
    const owner = claims.owner(key);
    if (owner) {
      filtered.set(u.id, 'ledger entry already served by ' + owner);
      continue;
    }
    const stale = staleAutofill(u, await preflightOf?.(u));
    if (stale) filtered.set(u.id, stale);
    else claims.claim(key, u.id);
  }
  return filtered;
}

function queueView(queue, state, context) {
  const ids = new Set(queue.units.map((u) => u?.id));
  const names = new Set(queue.units.map((u) => u?.name));
  const claims = ledgerClaims(queue.units, state, context);
  return {
    has: (u) => ids.has(u.id) || names.has(u.name) || Boolean(claims.owner(ledgerKey(u))),
    claim: (u) => { ids.add(u.id); names.add(u.name); claims.claim(ledgerKey(u), u.id); },
  };
}

async function appendCandidates({ candidates, fleet, queueFile, limit, hasCheckout, getState, preflightOf, claimsContext }) {
  if (!candidates.length) return [];
  const before = queueView(parseQueue(fs.readFileSync(queueFile, 'utf8')), getState(), { ...claimsContext, ledger: await claimsContext.readLedger(true) });
  const ready = [];
  let scratch;
  try {
    for (const candidate of candidates) {
      if (ready.length >= limit) break;
      const { id, name, repository, ledgerEntry, files, title, promptText } = candidate ?? {};
      if (typeof id !== 'string' || !/^[\w.-]+$/.test(id) || typeof name !== 'string' || !/^[a-z][a-z\d-]*$/.test(name)
        || typeof repository !== 'string' || !hasCheckout(repository) || typeof ledgerEntry !== 'string' || !ledgerKey(candidate) || before.has(candidate)
        || typeof title !== 'string' || !Array.isArray(files) || !files.length || !files.every(validFile) || typeof promptText !== 'string' || !promptText.trim()) continue;
      if (preflightOf) {
        scratch ??= fs.mkdtempSync(path.join(os.tmpdir(), 'agenv-autofill-'));
        const prompt = path.join(scratch, name + '.md');
        fs.writeFileSync(prompt, promptText);
        if ((await preflightOf({ id, name, repository, ledgerEntry, files, prompt })).unresolved) continue;
      }
      ready.push(candidate);
      before.claim(candidate);
    }
  } finally {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }
  if (!ready.length) return [];

  // Keep the selector, ledger scan and dispatch checks outside the lock; claim against the queue snapshot being written.
  const ledger = await claimsContext.readLedger(true);
  return updateQueue(queueFile, (queue) => {
    const state = getState();
    const current = queueView(queue, state, { ...claimsContext, ledger });
    const added = [];
    for (const candidate of ready) {
      if (current.has(candidate)) continue;
      const { id, name, repository, ledgerEntry, title, files, promptText } = candidate;
      const source = path.join(fleet.promptsDir, 'autofill', name + '.md');
      fs.mkdirSync(path.dirname(source), { recursive: true });
      fs.writeFileSync(source, promptText);
      const prompt = path.relative(fleet.inputsRoot, source).replaceAll('\\', '/');
      added.push({
        id, name, repository, ledgerEntry, title, files, prompt,
        base: repository + '@origin/main', machineClass: 'any runner', startNow: 'autofill',
        needs: ['checkout', 'models'], inputs: [], done: 'fleet/' + name + ' and out/REPORT.md',
        ...modelFor(title, files, { whenThrottled: fleet.models?.whenThrottled, throttled: state.throttled, throttledScopes: state.throttledScopes }),
      });
      current.claim(candidate);
    }
    queue.units.push(...added);
    return added;
  }, 'autofill');
}

export async function replenish({ fleet, queueFile, home, units, freeSeats, waiting, activeNames, hasCheckout, getState, preflightOf, claimsContext = autofillClaimContext({ fleet, home, now: Date.now() }), say }) {
  // One spare covers the next vacancy between passes.
  const limit = freeSeats + 1 - waiting;
  try {
    const ledger = await claimsContext.readLedger();
    const occupied = [...ledgerClaims(units, getState(), { ...claimsContext, ledger }).keys()];
    const candidates = await requestCandidates(fleet.autofill.command, home, { workspace: fleet.workspace, freeSeats, waiting, limit, occupied, activeNames, existingIds: units.map((u) => u.id) });
    const added = await appendCandidates({ candidates, fleet, queueFile, limit, hasCheckout, getState, preflightOf, claimsContext });
    say('autofill: added ' + added.length + ' of ' + limit + ' requested (' + waiting + ' waiting, ' + freeSeats + ' free seats)' + added.filter((r) => r.modelBeforeThrottle).map((r) => '; ' + r.id + ' written as ' + r.model + ' because ' + r.modelBeforeThrottle + ' is cooling down').join(''));
  } catch (e) {
    if (!(e instanceof Error)) throw e;
    say('autofill failed: ' + e.message);
  }
}
