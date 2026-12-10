// The kind table sets the permitted routes. A fresh paired decision may narrow and reorder them.
// The quota guard decides whether Claude has room; a hot or unavailable route never gets a launch.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classify, workKinds } from './work-kinds.mjs';
import { hotMark, scopeCooling } from './model-throttle.mjs';

export { THROTTLE_MS } from './model-throttle.mjs';

const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const relayOverflow = 'claude-sonnet-5-5';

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
export const isVisual = u => u.visual === true || u.model === 'fable' || u.skills?.some(s => /uiux|frontend|video|brand|design/i.test(s)) || workKinds.find(r => r.kind === classify(u).kind)?.routes.includes('fable');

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
export const isRelay = model => /^(?:gpt-|(?:xai\/)?grok-)/i.test(String(model ?? ''));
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

// Whether a model is cooling down for a unit, read the way pick reads it. The queue file's marks are keyed by the model id a session
// ran, a route name or the bare id, so a Claude route also matches a mark on any version of it.
export function coolingDown(model, u = {}, { throttled = {}, throttledScopes = {}, now = Date.now() } = {}) {
  if (scopeCooling(u, throttledScopes, now)) return true;
  const want = family(model);
  return Object.entries(throttled ?? {}).some(([key, at]) => hotMark(at, now) && (key === model || family(key) === want || (isClaude(want) && bare(key).startsWith('claude-' + want + '-'))));
}

// Quote at the same observation time as cooldowns. The dispatcher checks again before starting, reserving only when pacing.
// listModels returns the models opencodex serves, or null when it cannot say; a caller that passes none keeps the discovery rows alone.
export function pick(u, settings, { admission, depleted = false, effortPin = null, throttled = {}, throttledScopes = {}, now = Date.now(), hasGptRoute = true, listModels, failedTransport } = {}) {
  const { kind, source } = classify(u), row = workKinds.find(r => r.kind === kind);
  let basis = `kind ${kind} (${source})`, model = null, effort = effortPin ?? row?.effort;
  const hold = why => ({ kind, model, effort, basis, held: true, why });
  if (!row) return hold('unknown unit kind: ' + kind);
  for (const [key, label] of [['modelchk', 'modelchk'], ['ladder', 'model-ladder']]) {
    if (!fs.existsSync(settings[key])) throw new Error('model pick: missing ' + label + ' at ' + settings[key]);
  }
  const named = u.model ? family(u.model) : null;
  // Old opus/sonnet defaults are not pins. Inference cannot override a legacy row's explicit assignment,
  // but a Claude-only quality floor or an explicitly named kind still sets the permitted routes.
  const pin = named && (u.modelPinned === true || !['opus', 'sonnet'].includes(named)) ? named : null;
  const legacyPin = pin && source !== 'explicit' && (row.routes.includes(pin) || ['opus', 'sonnet'].includes(pin));
  if (pin && !row.routes.includes(pin) && !legacyPin) return hold('row model ' + u.model + ' conflicts with kind ' + kind);
  if (failedTransport === 'unknown') return hold('model route cut has no recorded launch model; inspect the session before using --retry');
  if (!failedTransport && depleted && !row.easy && !isRelay(pin)) return hold('weekly Claude pool empty: only easy work or an explicit eligible non-Claude assignment continues');
  const overflow = failedTransport === 'relay';
  const { routes, basis: decision } = overflow ? { routes: [relayOverflow], basis: 'Sonnet overflow after a relay cut' }
    : failedTransport === 'claude' ? measuredRoutes(settings, row)
      : pin ? { routes: [pin], basis: 'model named on the queue row' } : measuredRoutes(settings, row);
  basis += '; ' + (failedTransport === 'claude' ? 'relay only after a Claude route cut; ' : '') + decision;
  const candidates = [...new Set(failedTransport === 'claude' ? routes.filter(isRelay) : routes)];
  if (failedTransport === 'claude' && !candidates.length) return hold('no permitted relay model after a Claude route cut');
  const live = listModels ? listModels() : undefined;
  if (failedTransport && !live) return hold('alternate model route list unreadable after a route cut');
  let found = null;
  try { found = discovered(settings.routes); }
  catch (e) { if (!(e instanceof SyntaxError || (e instanceof Error && typeof e.code === 'string'))) throw e; }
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
  // Scope selectors named by the row describe its original route, not the alternate transport.
  const scopedHold = !failedTransport && scopeCooling(u, throttledScopes, now);
  const tried = [];
  for (let i = 0; i < candidates.length; i++) {
    const route = candidates[i];
    if ((failedTransport || isGpt(route)) && live && !live.some(id => bare(id) === bare(route))) {
      model = null;
      tried.push(route + (failedTransport ? ' unavailable in the alternate route model list' : ' unavailable in the live opencodex list'));
      continue;
    }
    if (overflow && found && [...found.disabled].some(id => bare(id) === route || bare(id) === family(route))) {
      tried.push(route + ' disabled in model discovery');
      continue;
    }
    model = resolve(route, ids);
    if (!model && unread && !isClaude(route) && !found?.disabled.has(route) && !found?.disabled.has(bare(route))) {
      model = route;
      alert = 'opencodex model list unreadable; ' + route + ' runs as named';
    }
    if (!model) { tried.push(route + ' unavailable'); continue; }
    const modelHeld = failedTransport ? coolingDown(model, {}, { throttled, now }) : [model, route, bare(route)].some(id => hotMark(throttled[id], now));
    if (scopedHold || modelHeld) {
      tried.push(model + (scopedHold ? ' account or route' : '') + ' cooling down after a 429 or hard stop');
      const fallback = family(settings.whenThrottled[model] ?? settings.whenThrottled[route] ?? settings.whenThrottled[bare(route)] ?? '');
      const next = candidates.indexOf(fallback, i + 1);
      if (next > i + 1) candidates.splice(i + 1, 0, ...candidates.splice(next, 1));
      continue;
    }
    if (isClaude(family(route))) {
      const budget = admission?.(model, now);
      if (!budget?.ok) return hold(budget?.why ?? 'no Claude daily allowance reading');
      basis += '; ' + budget.why;
    } else if (!hasGptRoute) return hold('no opencodex session route (routes.gpt)');
    // modelchk's effort dial is independent of the kind. Honor a configured ceiling for this model; never let a low pin buy Fable.
    if (overflow) effort = 'high';
    else {
      const agents = Object.values(read(settings.omo)['[codex]'].agents);
      const ceilings = agents.filter(a => family(a.model) === route).map(a => efforts.indexOf(a.reasoning)).filter(n => n >= 0);
      const intent = { glance: 'low', measured: 'medium', thorough: 'high', exhaustive: 'max' }[u.modelchkEffort];
      const requested = intent ?? row.effort;
      effort = effortPin ?? (ceilings.length ? efforts[Math.min(efforts.indexOf(requested), Math.max(...ceilings))] : requested);
      if (!efforts.includes(effort)) return hold('invalid effort ' + effort);
      if (route === 'fable' && efforts.indexOf(effort) < efforts.indexOf('high')) effort = 'high';
      // grok-4.7 never runs below high, and runs at xhigh unless the route's ceiling or an explicit pin is only high (founder 2026-12-05 07:42).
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
