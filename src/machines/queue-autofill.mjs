import fs from 'node:fs';
import path from 'node:path';
import { run } from '../runtime.mjs';
import { classify, workKinds } from './work-kinds.mjs';
import { coolingDown, family } from './model-pick.mjs';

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

export function appendCandidates({ candidates, fleet, queueFile, limit, ledgerKey, hasCheckout, getState, now = Date.now() }) {
  // The selector ran against an earlier snapshot. Read the current queue before a single atomic append.
  const raw = fs.readFileSync(queueFile, 'utf8');
  const queue = JSON.parse(raw);
  const state = getState();
  const ids = new Set(queue.units.map((u) => u.id));
  const names = new Set(queue.units.map((u) => u.name));
  const occupied = new Set(queue.units.filter((u) => !state.launched[u.id]?.ended || state.hold?.includes(u.id) || state.skip?.includes(u.id)).map(ledgerKey));
  const added = [];
  for (const candidate of candidates) {
    if (added.length >= limit) break;
    const { id, name, repository, ledgerEntry, files, title, promptText } = candidate ?? {};
    if (typeof id !== 'string' || !/^[\w.-]+$/.test(id) || ids.has(id) || typeof name !== 'string' || !/^[a-z][a-z\d-]*$/.test(name) || names.has(name)
      || typeof repository !== 'string' || !hasCheckout(repository) || typeof ledgerEntry !== 'string' || !ledgerEntry.trim() || occupied.has(ledgerEntry)
      || typeof title !== 'string' || !Array.isArray(files) || !files.length || !files.every(validFile) || typeof promptText !== 'string' || !promptText.trim()) continue;
    const source = path.join(fleet.promptsDir, 'autofill', name + '.md');
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, promptText);
    const prompt = path.relative(fleet.inputsRoot, source).replaceAll('\\', '/');
    added.push({
      id, name, repository, ledgerEntry, title, files, prompt,
      base: repository + '@origin/main', machineClass: 'any runner', startNow: 'autofill',
      needs: ['checkout', 'models'], inputs: [], done: 'fleet/' + name + ' and out/REPORT.md',
      ...modelFor(title, files, { whenThrottled: fleet.models?.whenThrottled, throttled: state.throttled, throttledScopes: state.throttledScopes, now }),
    });
    ids.add(id);
    names.add(name);
    occupied.add(ledgerEntry);
  }
  if (!added.length) return added;
  queue.units.push(...added);
  const indent = /^\{\r?\n([ \t]+)/.exec(raw)?.[1] ?? '';
  const tmp = queueFile + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(queue, null, indent) + '\n');
  fs.renameSync(tmp, queueFile);
  return added;
}
