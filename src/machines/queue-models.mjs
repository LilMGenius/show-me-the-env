import { isDeepStrictEqual } from 'node:util';
import { claudeAdmission, poolDepleted } from './claude-budget.mjs';
import { correctRowModel, family, isGpt, isRelay, liveModels, pick, probeGptModel } from './model-pick.mjs';
import { QueueConflictError, updateQueue } from './queue-rows.mjs';
import { refreshQuotaGuard } from './quota-guard-sync.mjs';

// routes.gpt is where the runner connects. The watcher is on the other end of the runner's reverse forward.
function watcherGptBase(fleet, runner) {
  const base = fleet.routes.gpt;
  if (!base || !URL.canParse(base)) return base;
  const url = new URL(base);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return base;
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const tunnel = fleet.tunnels?.find(t => t.runner === runner && t.remote === port);
  if (!tunnel) return base;
  url.hostname = '127.0.0.1';
  url.port = String(tunnel.local);
  return url.href;
}

const routeResult = ({ endpoint, status, error }) => [endpoint, status === null ? 'no HTTP response' : `HTTP ${status}`, error].filter(Boolean).join(': ');

async function saveCorrection(queueFile, before, after) {
  try {
    const written = await updateQueue(queueFile, (queue) => {
      const rows = queue.units.filter((row) => row?.id === before.id);
      if (rows.length !== 1 || !isDeepStrictEqual(rows[0], before)) return false;
      rows[0].model = after.model;
      if (after.modelPinned === true) rows[0].modelPinned = true;
      return true;
    }, 'watcher-model-repair');
    return written ? null : 'queue row changed before its model could be repaired; retrying next pass';
  } catch (error) {
    if (error instanceof QueueConflictError) return 'queue write conflict while repairing the row model; retrying next pass';
    throw error;
  }
}

export function passModels({ fleet, queueFile, state, pins, shadow, routeReads, say, refresh = refreshQuotaGuard }) {
  const { shareFile, claudeLaunchPoints: launchPoints, claudePacing: pacing = true } = fleet.models;
  const budget = (u, model, options) => claudeAdmission({ shareFile, ledgerFile: shareFile && shareFile + '.dispatch.json', launchPoints, model, minutes: u.minutes ?? 60, pacing, ...options });
  const held = new Set(), reported = new Set();
  let planned = 0, refreshed, refreshFailure;
  const refreshOnce = () => refreshed ??= refresh(fleet.quotaGuard).then(failure => { refreshFailure = failure; });
  const explainQuote = (quote) => {
    if (quote.ok) return quote;
    // A failed guard run can stamp an empty observation. Preserve the failure even though its timestamp is fresh.
    if (refreshFailure) return { ...quote, why: `Claude quota guard refresh failed: ${refreshFailure}; ${quote.why}` };
    if (refreshed && quote.staleReading) return { ...quote, why: 'Claude quota guard refresh completed without a usable reading; ' + quote.why };
    return quote;
  };
  const observe = async (base, model, read, label) => {
    const key = JSON.stringify([base, fleet.token, model]);
    if (!routeReads.has(key)) {
      // Shadow plans reuse real observations for the self-check but never spend model quota themselves.
      if (shadow && model) return null;
      routeReads.set(key, read());
    }
    const result = await routeReads.get(key);
    if (!reported.has(key)) {
      reported.add(key);
      say(label + (result.error || result.claude ? ' alert: ' : ': ') + routeResult(result)
        + (result.model ? '; ' + model + ' answered by ' + result.model : ''));
    }
    return result;
  };

  const modelOf = async (queued, runner) => {
    const u = correctRowModel(queued);
    if (u !== queued && !shadow) {
      const why = await saveCorrection(queueFile, queued, u);
      if (why) {
        held.add(u.id);
        return { held: true, basis: 'model repair', why };
      }
      say(`launch WARN ${u.id}: row model ${queued.model} corrected to ${u.model}`.replace(/\s+/g, ' '));
    }
    const routeRetry = Object.hasOwn(state.routeRetries ?? {}, u.id) ? state.routeRetries[u.id] : undefined;
    const base = watcherGptBase(fleet, runner);
    const list = await observe(base, null, () => liveModels(base, fleet.token), 'model list');
    let quote;
    const select = (now) => {
      quote = undefined;
      const admission = (model, at) => {
        quote = explainQuote(budget(u, model, { now: at }));
        return pacing && quote.ok && quote.available - planned < launchPoints ? { ok: false, why: 'daily allowance already allocated to earlier picks in this pass' } : quote;
      };
      return pick(u, fleet.models, { admission, depleted: poolDepleted(shareFile, now), now, hasGptRoute: !!fleet.routes.gpt,
        effortPin: pins[u.id] ?? u.effort, throttled: state.throttled, throttledScopes: state.throttledScopes, listModels: () => list.ids ?? null, routeRetry });
    };
    let chosen = select(Date.now());
    if (quote?.staleReading && !shadow) {
      await refreshOnce();
      chosen = select(Date.now());
    }
    const checkRetryRelay = routeRetry && isRelay(chosen.model);
    const checkGpt = isGpt(chosen.model) && list.status !== null && ![401, 403].includes(list.status);
    if (!chosen.held && (checkRetryRelay || checkGpt)) {
      const probe = await observe(base, chosen.model, () => probeGptModel(base, fleet.token, chosen.model), 'GPT route probe');
      let why;
      if (probe?.claude) why = `opencodex ${chosen.model} answered by ${probe.model}; holding GPT dispatch on this route`;
      else if (checkRetryRelay && probe) {
        if (!probe.model) why = 'alternative relay route did not answer successfully: ' + routeResult(probe);
        else if (family(probe.model) === family(routeRetry.model)) why = 'alternative relay answered with the failed model ' + probe.model;
      }
      if (why) chosen = { ...chosen, held: true, why };
    }
    if (chosen.held) held.add(u.id);
    else if (pacing && quote) planned += launchPoints;
    return { ...chosen, needsClaudeAdmission: Boolean(quote) };
  };

  const reserve = async (u, model, holdReason) => {
    let quote = budget(u, model, { reserve: pacing });
    if (quote.staleReading) {
      await refreshOnce();
      const why = holdReason();
      if (why) return { ok: false, why };
      quote = budget(u, model, { reserve: pacing });
    }
    if (!quote.ok) held.add(u.id);
    return explainQuote(quote);
  };
  return { modelOf, reserve, held };
}
