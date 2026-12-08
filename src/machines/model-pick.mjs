// The kind table sets the permitted routes. A fresh paired decision may narrow and reorder them.
// The quota guard decides whether Claude has room; a hot or unavailable route never gets a launch.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classify, workKinds } from './work-kinds.mjs';

const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
export const THROTTLE_MS = 30 * 60 * 1000;
// Two anonymous ends less than 10 minutes apart corroborate a model-wide issue over several watch passes,
// without turning one account's transient 429 into a fleet-wide hold.
const CORROBORATION_MS = 10 * 60 * 1000;
const hardStop = /(?<![\w-])402(?![\w-])|payment required|billing[ _-]?exhausted|hard[ _-]?lock|account is blocked|insufficient[ _-]?credits?|out of credits?|credits?[ _-]?exhausted|credit balance (?:is )?(?:too low|exhausted)|quota[ _-]?exhausted/i;
const rateStop = /(?<![\w-])429(?![\w-])|rate[ _-]?limit|overloaded|insufficient[ _-]?quota|quota[ _-]?(?:exceeded|reached|limit)|usage[ _-]?limit|(?:exceeded|reached) your (?:current )?quota/i;
const routeStop = /the model route (?:failed|did not answer)/i;
const scopeKey = (scope, id) => typeof id === 'string' && /^[\w.@-]{1,128}$/.test(id) ? scope + ':' + id : null;

// A provider cut can switch this unit even when there is not enough evidence for an automatic fleet-wide hold.
export function observeModelEnd(state, { model, endStatus, last, endRecord = {} }, now) {
  const reportLine = (line) => String(line ?? '').replace(/^[\s>*_\x60#-]+/, '');
  const finalLine = reportLine(endRecord.statusLine ?? last);
  if (/^DONE\b/.test(reportLine(last)) || /^DONE\b/.test(finalLine) || endRecord.continueStop === 'STATUS.md ends with DONE' || /\(done: STATUS\.md ends with DONE\)/.test(endStatus)) return { failed: false };
  // Only the wrapper's route stop reason is evidence, not numbers in the duration, turns or cost fields.
  const wrapperStop = /\(done: (the model route [^\r\n]*)\)$/.exec(endStatus)?.[1];
  const evidence = [wrapperStop, endRecord.continueStop, endRecord.error].join('\n');
  // A report discussing an HTTP regression is not itself provider evidence. A BLOCKED line must lead with the failure.
  const blocker = /^BLOCKED(?:\s+[\w-]+)?:\s*(.*)/.exec(finalLine)?.[1] ?? '';
  const reported = blocker.replace(/^(?:API Error:?\s*)?(?:HTTP\s+)?/i, '');
  const hard = hardStop.test(evidence) || reported.search(hardStop) === 0;
  const failed = hard || rateStop.test(evidence) || routeStop.test(evidence) || reported.search(rateStop) === 0 || reported.search(routeStop) === 0
    || /^API Error[^\n]*(?:connection refused|ECONNREFUSED|ECONNRESET|connection timed out)/i.test(endRecord.error ?? '');
  return { failed, mark: failed ? recordThrottle(state, model, endRecord, [evidence, reported].join('\n'), hard, now) : null };
}

function recordThrottle(state, model, endRecord, text, hard, now) {
  const account = scopeKey('account', endRecord.account ?? /\baccount=([\w.@-]+)(?=\s|[,;)]|$)/i.exec(text)?.[1]);
  const route = scopeKey('route', endRecord.routeKey ?? /\brouteKey=([\w.@-]+)(?=\s|[,;)]|$)/i.exec(text)?.[1]);
  const endedAt = Date.parse(endRecord.endedAt);
  const at = Number.isFinite(endedAt) ? Math.min(endedAt, now) : now;
  const reason = hard ? 'a billing or account hard stop' : 'a 429 or route failure';
  const scope = account ?? route;
  if (scope) {
    const marks = (state.throttledScopes ??= {});
    if (now - at >= THROTTLE_MS) return null;
    marks[scope] = Math.max(marks[scope] ?? 0, at);
    return (account ? 'account' : 'route') + ': ' + reason;
  }
  if (!model || now - at >= THROTTLE_MS + CORROBORATION_MS) return null;
  let markAt = at;
  if (!hard) {
    const ends = (state.throttleEnds ??= {});
    const recent = (Object.hasOwn(ends, model) ? ends[model] : []).filter(t => now - t < THROTTLE_MS + CORROBORATION_MS);
    ends[model] = [...recent, at];
    const pair = recent.filter(t => Math.abs(at - t) < CORROBORATION_MS);
    if (!pair.length) return null;
    markAt = Math.max(at, ...pair);
  }
  if (now - markAt >= THROTTLE_MS) return null;
  const marks = (state.throttled ??= {});
  marks[model] = Math.max(marks[model] ?? 0, markAt);
  return 'model ' + model + ': ' + (hard ? reason : 'two unattributed 429 or route failures');
}
export function modelSettings(models = {}, home = os.homedir()) {
  const expand = f => f.replace(/^~(?=[\\/]|$)/, home);
  const skills = expand(models.skills ?? '~/.agents/skills');
  return {
    omo: expand(models.omo ?? '~/.omo/omo.jsonc'),
    routes: expand(models.routes ?? '~/.opencodex/config.json'),
    ladder: path.join(skills, 'model-ladder', 'scripts', 'ladder.mjs'),
    modelchk: path.join(skills, 'modelchk', 'SKILL.md'),
    decisions: (models.decisions ?? []).map(expand),
    whenThrottled: models.whenThrottled ?? {},
    shareFile: models.shareFile ? expand(models.shareFile) : null,
    claudeLaunchPoints: models.claudeLaunchPoints,
    claudePacing: models.claudePacing !== false,
  };
}

// Machine placement, not permission to spend Fable: a frontend fix can need a visual runner but not a creative model.
export function isVisual(u) {
  if (u.visual === true || u.skills?.some(s => /uiux|frontend|video|brand|design/i.test(s))) return true;
  const { row, conflict } = routingOf(u);
  return (!conflict && u.model === 'fable') || row?.routes.includes('fable');
}

// Aggregate share for readers of the guard's history; daily admission uses reset-window data instead.
export function shareLeft(file) {
  if (!file) return Infinity;
  try {
    const { hist, held = {} } = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Object.entries(hist.at(-1).w).filter(([id]) => !held[id]).reduce((sum, [, weekly]) => sum + weekly, 0);
  } catch { return 0; }
}

const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\s*\/\/.*$/gm, ''));
const bare = id => String(id).split('/').at(-1);
export const isClaude = route => ['opus', 'sonnet', 'fable'].includes(route);
export const isGpt = route => /^gpt-/.test(route);
export const isRelay = route => isGpt(route) || /^xai\/grok-/.test(route);
export const family = id => {
  const m = bare(id);
  if (/^claude-(opus|sonnet|fable)-/.test(m)) return m.split('-')[1];
  return m.startsWith('grok-') ? 'xai/' + m : m;
};

function discovered(file) {
  const cfg = read(file), disabled = new Set(cfg.disabledModels ?? []), ids = new Set();
  for (const [provider, row] of Object.entries(cfg.modelDiscovery?.knownModels ?? {})) {
    for (const id of row.ids ?? []) {
      const model = bare(id);
      if (disabled.has(provider + '/' + model) || disabled.has(id) || disabled.has(model) || (model.startsWith('grok-') && disabled.has(family(model)))) continue;
      ids.add(model);
      if (model.startsWith('grok-')) ids.add(family(model));
    }
  }
  return { ids, disabled };
}

async function readRoute(base, token, resource, body, decode) {
  const result = { endpoint: null, status: null };
  if (!base) return { ...result, error: 'no routes.gpt configured' };
  const url = URL.canParse(base) ? new URL(base) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    return { ...result, error: 'invalid routes.gpt URL (expected an HTTP base without credentials, query or fragment)' };
  }
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1/' + resource;
  result.endpoint = url.href;
  const headers = { authorization: 'Bearer ' + token, 'x-api-key': token };
  if (body) Object.assign(headers, { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' });
  try {
    const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(body ? 15000 : 5000),
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    result.status = response.status;
    if (!response.ok) {
      await response.body?.cancel();
      const error = ({ 401: 'unauthorized', 403: 'forbidden', 404: 'endpoint not found' })[response.status] ?? 'request rejected';
      return { ...result, error };
    }
    const data = decode(await response.json());
    return data ? { ...result, ...data } : { ...result, error: 'unexpected response shape' };
  } catch (e) {
    const error = e.name === 'SyntaxError' ? 'invalid JSON' : e.name === 'TimeoutError' ? 'request timed out'
      : e.cause?.code ?? e.cause?.errors?.[0]?.code ?? e.code ?? 'request failed';
    return { ...result, error };
  }
}

// Discovery can be stale in either direction. Read what the relay actually advertises for GPT.
export function liveModels(base, token = 'relay') {
  return readRoute(base, token, 'models', null, body => {
    const rows = body?.data;
    return Array.isArray(rows) && rows.every(row => typeof row?.id === 'string' && row.id.length) ? { ids: rows.map(row => row.id) } : null;
  });
}

// Use the Messages path a runner actually uses. A listed GPT alias can still answer via Claude.
export function probeGptModel(base, token, model) {
  const body = { model, max_tokens: 1, messages: [{ role: 'user', content: 'Reply OK.' }] };
  return readRoute(base, token, 'messages', body, data => {
    const answered = data?.model;
    if (typeof answered !== 'string' || !/^[\w./:@-]{1,128}$/.test(answered)) return null;
    return { model: answered, claude: /^claude(?:-|$)/i.test(bare(answered)) || isClaude(family(answered)) };
  });
}

function resolve(route, ids) {
  if (!isClaude(route)) return ids.has(route) ? route : null;
  const versions = [...ids].filter(id => new RegExp('^claude-' + route + '-[0-9-]+$').test(id));
  if (route !== 'fable') return versions.length || ids.has(route) ? route : null;
  return versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0] ?? null;
}

function measuredRoutes(settings, row) {
  const task = 'runner-' + row.kind;
  for (const file of settings.decisions.filter(fs.existsSync)) {
    const decision = read(file).tasks?.[task];
    if (!decision) continue;
    const due = spawnSync(process.execPath, [settings.ladder, '--due', file], { encoding: 'utf8', windowsHide: true });
    if (due.status !== 0 && due.status !== 1) throw new Error('model-ladder --due failed: ' + (due.error?.message ?? due.stderr));
    if (due.status === 1 && due.stdout.split(/[:,\s]+/).includes(task)) continue;
    return { routes: (decision.ladder ?? []).map(family).filter(r => row.routes.includes(r)), basis: 'paired ' + task };
  }
  return { routes: row.routes, basis: 'work table (no current paired result)' };
}

// A mark is the time a cooldown began and holds for THROTTLE_MS after it, so a mark in the future (a person's hold) holds until
// THROTTLE_MS after that time. Account and route marks cool every unit that names the account or route.
const hotMark = (at, now) => Number.isFinite(at) && now - at < THROTTLE_MS;
const scopeCooling = (u, throttledScopes = {}, now = Date.now()) => [scopeKey('account', u.account), scopeKey('route', u.routeKey)].some(key => key && hotMark(throttledScopes[key], now));
// Whether a model is cooling down for a unit, read the way pick reads it. The queue file's marks are keyed by the model id a session
// ran, a route name or the bare id, so a Claude route also matches a mark on any version of it.
export function coolingDown(model, u = {}, { throttled = {}, throttledScopes = {}, now = Date.now() } = {}) {
  if (scopeCooling(u, throttledScopes, now)) return true;
  const want = family(model);
  return Object.entries(throttled ?? {}).some(([key, at]) => hotMark(at, now) && (key === model || family(key) === want || (isClaude(want) && bare(key).startsWith('claude-' + want + '-'))));
}

const legacyDefault = (model) => model === 'opus' || model === 'sonnet';

function routingOf(u) {
  const { kind, source } = classify(u), row = workKinds.find(r => r.kind === kind);
  const named = u.model ? family(u.model) : null;
  // Old opus/sonnet defaults are not pins; legacy explicit assignments can override inference, not an explicit kind.
  const pin = named && (u.modelPinned === true || !legacyDefault(named)) ? named : null;
  const conflict = Boolean(row && pin && !row.routes.includes(pin) && !(source !== 'explicit' && legacyDefault(pin)));
  return { kind, source, row, pin, conflict };
}

export function correctRowModel(u) {
  const { row, conflict } = routingOf(u);
  if (!conflict) return u;
  const [model] = row.routes;
  return { ...u, model, ...(legacyDefault(model) && { modelPinned: true }) };
}

// Quote at the same observation time as cooldowns. The dispatcher checks again before starting, reserving only when pacing.
// listModels returns the models opencodex serves, or null when it cannot say; a caller that passes none keeps the discovery rows alone.
export function pick(u, settings, { admission, depleted = false, effortPin = null, throttled = {}, throttledScopes = {}, now = Date.now(), hasGptRoute = true, listModels, routeRetry } = {}) {
  const { kind, source, row, pin, conflict } = routingOf(u);
  let basis = `kind ${kind} (${source})`, model = null, effort = effortPin ?? row?.effort;
  const failedRoute = routeRetry?.model && family(routeRetry.model);
  if (routeRetry) basis += '; model-route retry';
  const hold = why => ({ kind, model, effort, basis, held: true, why });
  if (!row) return hold('unknown unit kind: ' + kind);
  for (const [key, label] of [['modelchk', 'modelchk'], ['ladder', 'model-ladder']]) {
    if (!fs.existsSync(settings[key])) throw new Error('model pick: missing ' + label + ' at ' + settings[key]);
  }
  if (conflict) return hold('row model ' + u.model + ' conflicts with kind ' + kind);
  if (routeRetry && !failedRoute) return hold('the failed model route is unknown');
  if (depleted && !row.easy && !isRelay(pin)) return hold('weekly Claude pool empty: only easy work or an explicit eligible non-Claude assignment continues');
  const { routes, basis: decision } = pin ? { routes: [pin], basis: 'model named on the queue row' } : measuredRoutes(settings, row);
  basis += '; ' + decision;
  let found = null;
  try { found = discovered(settings.routes); } catch {}
  const live = listModels ? listModels() : undefined;
  if (!found && !live) {
    if (live === undefined) return hold('cannot read model discovery at ' + settings.routes);
    found = { ids: new Set(), disabled: new Set() };
  }
  const ids = found ? found.ids : new Set();
  for (const id of live ?? []) {
    const model = bare(id);
    if (found?.disabled.has(id) || found?.disabled.has(model) || (model.startsWith('grok-') && found?.disabled.has(family(model)))) continue;
    ids.add(model);
    if (model.startsWith('grok-')) ids.add(family(model));
  }
  // When opencodex cannot say what it serves, a GPT or Grok route runs as the row or kind names it and the pass says so once,
  // since a missing list is no evidence the model is gone and holding every unit on it starved the queue.
  const unread = live === null;
  let alert = '';
  const hot = at => hotMark(at, now);
  const scopedHold = scopeCooling(u, throttledScopes, now);
  const candidates = [...new Set(routes)];
  const tried = [];
  for (let i = 0; i < candidates.length; i++) {
    const primary = candidates[i];
    const retryOffPrimary = failedRoute === primary;
    const relayCooled = isRelay(primary) && coolingDown(primary, {}, { throttled, now });
    const overflow = isRelay(primary) && !scopedHold && (retryOffPrimary || relayCooled) ? row.overflow : null;
    const route = overflow?.model ?? primary;
    if (family(route) === failedRoute) {
      tried.push(route + ' already failed for this unit');
      continue;
    }
    if (overflow) {
      tried.push(primary + (retryOffPrimary ? ' already failed for this unit' : ' cooling down'));
      basis += relayCooled ? '; relay quota overflow' : '; retry off the failed relay model';
      effort = overflow.effort;
    }
    const claude = isClaude(family(route));
    if (isGpt(route) && live && !live.some(id => bare(id) === route)) {
      model = null;
      tried.push(route + ' unavailable in the live opencodex list');
      continue;
    }
    model = resolve(route, ids);
    if (!model && unread && !claude && !found?.disabled.has(route) && !found?.disabled.has(bare(route))) {
      model = route;
      alert = 'opencodex model list unreadable; ' + route + ' runs as named';
    }
    if (!model) { tried.push(route + ' unavailable'); continue; }
    if (scopedHold || (overflow ? coolingDown(model, {}, { throttled, now }) : [model, route, bare(route)].some(id => hot(throttled[id])))) {
      tried.push(model + (scopedHold ? ' account or route' : '') + ' cooling down after a 429 or hard stop');
      const fallback = family(settings.whenThrottled[model] ?? settings.whenThrottled[route] ?? settings.whenThrottled[bare(route)] ?? '');
      const next = candidates.indexOf(fallback, i + 1);
      if (next > i + 1) candidates.splice(i + 1, 0, ...candidates.splice(next, 1));
      continue;
    }
    if (claude) {
      const budget = admission?.(model, now);
      if (!budget?.ok) return hold(budget?.why ?? 'no Claude daily allowance reading');
      basis += '; ' + budget.why;
    } else if (!hasGptRoute) return hold('no opencodex session route (routes.gpt)');
    if (!overflow) {
      // modelchk's effort dial is independent of the kind. Honor a configured ceiling; never let a low pin buy Fable.
      const agents = Object.values(read(settings.omo)['[codex]'].agents);
      const ceilings = agents.filter(a => family(a.model) === route).map(a => efforts.indexOf(a.reasoning)).filter(n => n >= 0);
      const intent = { glance: 'low', measured: 'medium', thorough: 'high', exhaustive: 'max' }[u.modelchkEffort];
      const requested = intent ?? row.effort;
      effort = effortPin ?? (ceilings.length ? efforts[Math.min(efforts.indexOf(requested), Math.max(...ceilings))] : requested);
      if (!efforts.includes(effort)) return hold('invalid effort ' + effort);
      if (route === 'fable' && efforts.indexOf(effort) < efforts.indexOf('high')) effort = 'high';
      // Grok 4.7 defaults to xhigh and never runs below high (founder 2026-12-05 07:42).
      if (route === 'xai/grok-4.7' || bare(route) === 'grok-4.7') {
        const cap = ceilings.length ? Math.max(...ceilings) : efforts.indexOf('xhigh');
        const want = effortPin ? efforts.indexOf(effortPin) : efforts.indexOf('xhigh');
        effort = efforts[Math.max(efforts.indexOf('high'), Math.min(want, cap))];
      }
    }
    if (tried.length) basis += '; skipped ' + tried.join('; ');
    if (alert) basis += '; ' + alert;
    return { kind, model, effort, basis, held: false, why: '', alert };
  }
  return hold(tried.join('; ') || 'no permitted rung in ' + decision);
}
