// A failed attempt is enough to reroute that unit, not necessarily enough to cool the model for the fleet.
export const THROTTLE_MS = 30 * 60_000;
const CORROBORATION_MS = 10 * 60_000;
const hardStop = /billing[ _-]?exhausted|hard[ _-]?lock|account is blocked|organization_on_hold|(?<![\w-])402(?![\w-])|payment required|\b(?:insufficient|exhausted|no) (?:\w+ )?credits?\b|\bcredits? (?:exhausted|depleted|limit reached)\b|\bquota[ _-](?:exceeded|exhausted|depleted|limit reached)\b|\b(?:insufficient|exceeded|exhausted)[ _-]quota\b/i;
const rateStop = /(?<![\w-])429(?![\w-])|rate[ _-]?limit|overloaded|the model route (?:failed|did not answer)/i;
const scopeKey = (scope, id) => typeof id === 'string' && /^[\w.@-]{1,128}$/.test(id) ? scope + ':' + id : null;

// A progress note can discuss an error without the session itself failing. Use the wrapper's end evidence for a cut;
// legacy BLOCKED or explicit API-error lines can still supply a throttle observation.
export function routeFailure({ endStatus, last, endRecord = {} }) {
  const finalLine = String(endRecord.statusLine ?? last ?? '').replace(/^[\s>*_\x60#-]+/, '');
  if (/^DONE\b/.test(finalLine) || endRecord.continueStop === 'STATUS.md ends with DONE' || /\(done: STATUS\.md ends with DONE\)/.test(endStatus)) return null;
  const status = endStatus.slice(endStatus.indexOf(' | ') < 0 ? 0 : endStatus.indexOf(' | ') + 3);
  const text = [status, endRecord.continueStop, endRecord.error, /^(?:BLOCKED\b|API Error\b)/i.test(finalLine) ? finalLine : ''].join('\n');
  const hard = hardStop.test(text);
  if (!hard && !rateStop.test(text)) return null;
  const account = scopeKey('account', endRecord.account ?? /\baccount=([\w.@-]+)(?=\s|[,;)]|$)/i.exec(text)?.[1]);
  const route = scopeKey('route', endRecord.routeKey ?? /\brouteKey=([\w.@-]+)(?=\s|[,;)]|$)/i.exec(text)?.[1]);
  return { hard, account, route, endedAt: Date.parse(endRecord.endedAt), reason: hard ? 'billing, quota or account hard stop' : 'rate limit or model route failure' };
}

// Reconciliation records each ended session once. Observations and holds both live in queue state.
export function recordThrottle(state, failure, { model, now }) {
  const { hard, account, route, endedAt, reason } = failure;
  const at = Number.isFinite(endedAt) ? Math.min(endedAt, now) : now;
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

// A mark in the future (an operator hold) holds until THROTTLE_MS after that time.
export const hotMark = (at, now) => Number.isFinite(at) && now - at < THROTTLE_MS;
export const scopeCooling = (u, throttledScopes, now) => [scopeKey('account', u.account), scopeKey('route', u.routeKey)].some(key => key && hotMark(throttledScopes[key], now));
