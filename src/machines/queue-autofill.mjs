import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../runtime.mjs';
import { classify, workKinds } from './work-kinds.mjs';
import { coolingDown, family } from './model-pick.mjs';
import { ledgerKey, parseQueue, writeQueue } from './queue-rows.mjs';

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

function ledgerClaims(units, state) {
  const claims = new Map();
  for (const u of units) {
    if (!u?.id || (state.launched[u.id]?.ended && !state.hold?.includes(u.id) && !state.skip?.includes(u.id))) continue;
    const key = ledgerKey(u);
    if (key && !claims.has(key)) claims.set(key, u.id);
  }
  return claims;
}

export async function filterPendingAutofill({ units, waiting, state, preflightOf }) {
  // Started work and operator rows take priority over pending generated rows, even if queued later.
  const claims = ledgerClaims(units.filter((u) => !generated(u) || state.launched[u.id]), state);
  const filtered = new Map();
  for (const u of waiting) {
    if (!generated(u)) continue;
    const key = ledgerKey(u);
    if (!key) continue;
    const owner = claims.get(key);
    if (owner) {
      filtered.set(u.id, 'ledger entry already served by ' + owner);
      continue;
    }
    const stale = staleAutofill(u, await preflightOf?.(u));
    if (stale) filtered.set(u.id, stale);
    else claims.set(key, u.id);
  }
  return filtered;
}

function queueView(queueFile, getState) {
  const raw = fs.readFileSync(queueFile, 'utf8');
  const queue = parseQueue(raw);
  const state = getState();
  const ids = new Set(queue.units.map((u) => u?.id));
  const names = new Set(queue.units.map((u) => u?.name));
  const claims = ledgerClaims(queue.units, state);
  return {
    raw, queue, state,
    has: (u) => ids.has(u.id) || names.has(u.name) || claims.has(ledgerKey(u)),
    claim: (u) => { ids.add(u.id); names.add(u.name); claims.set(ledgerKey(u), u.id); },
  };
}

async function appendCandidates({ candidates, fleet, queueFile, limit, hasCheckout, getState, preflightOf }) {
  const before = queueView(queueFile, getState);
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

  // The selector and dispatch checks can take time. Reread before committing one atomic queue update.
  const current = queueView(queueFile, getState);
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
      ...modelFor(title, files, { whenThrottled: fleet.models?.whenThrottled, throttled: current.state.throttled, throttledScopes: current.state.throttledScopes }),
    });
    current.claim(candidate);
  }
  if (added.length) {
    current.queue.units.push(...added);
    writeQueue(queueFile, current.raw, current.queue);
  }
  return added;
}

export async function replenish({ fleet, queueFile, home, units, freeSeats, waiting, activeNames, hasCheckout, getState, preflightOf, say }) {
  // One spare covers the next vacancy between passes.
  const limit = freeSeats + 1 - waiting;
  const occupied = [...ledgerClaims(units, getState()).keys()];
  try {
    const candidates = await requestCandidates(fleet.autofill.command, home, { workspace: fleet.workspace, freeSeats, waiting, limit, occupied, activeNames, existingIds: units.map((u) => u.id) });
    const added = await appendCandidates({ candidates, fleet, queueFile, limit, hasCheckout, getState, preflightOf });
    say('autofill: added ' + added.length + ' of ' + limit + ' requested (' + waiting + ' waiting, ' + freeSeats + ' free seats)' + added.filter((r) => r.modelBeforeThrottle).map((r) => '; ' + r.id + ' written as ' + r.model + ' because ' + r.modelBeforeThrottle + ' is cooling down').join(''));
  } catch (e) {
    if (!(e instanceof Error)) throw e;
    say('autofill failed: ' + e.message);
  }
}
