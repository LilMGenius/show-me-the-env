// Queue-facing route checks and Claude budget reservations. Model policy is in model-pick.mjs.
import { claudeAdmission, poolDepleted } from './claude-budget.mjs';
import { isClaude, isGpt, isRelay, family, liveModels, pick, probeGptModel } from './model-pick.mjs';

// A runner's loopback relay is normally the other end of its reverse forward from this watcher.
function watcherBase(fleet, runner, transport) {
  const base = fleet.routes[transport];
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

export function planQueueModels({ fleet, shadow, say, state, currentMarks, routeReads, pins, now }) {
  const { shareFile, claudeLaunchPoints: launchPoints, claudePacing: pacing = true } = fleet.models;
  const budget = (u, { model, reserve, now }) => claudeAdmission({ shareFile, ledgerFile: shareFile && shareFile + '.dispatch.json', launchPoints, model, minutes: u.minutes ?? 60, pacing, reserve, now });
  const depleted = poolDepleted(shareFile, now);
  const modelHeld = new Set(), reported = new Set();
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
  let planned = 0;
  const modelOf = async (u, runner) => {
    const cut = state.cut?.[u.id]?.at(-1)?.routeRetry;
    // --retry explicitly advances the attempt; an automatic retry keeps its route choice across passes.
    const failedTransport = cut && cut.attempt === state.retry[u.id]
      ? isRelay(cut.model) ? 'relay' : isClaude(family(cut.model)) ? 'claude' : 'unknown'
      : undefined;
    let needsClaudeAdmission = false;
    const admission = (model, at) => {
      needsClaudeAdmission = true;
      const quote = budget(u, { model, now: at });
      return pacing && quote.ok && quote.available - planned < launchPoints ? { ok: false, why: 'daily allowance already allocated to earlier picks in this pass' } : quote;
    };
    const transport = failedTransport === 'relay' ? 'claude' : 'gpt';
    const base = watcherBase(fleet, runner, transport);
    const list = failedTransport && (!base || failedTransport === 'unknown') ? null
      : await observe(base, null, () => liveModels(base, fleet.token), transport === 'claude' ? 'Claude retry model list' : 'model list');
    const chosen = pick(u, fleet.models, { admission, depleted, now, hasGptRoute: !!fleet.routes.gpt, effortPin: pins[u.id] ?? u.effort, ...currentMarks(), failedTransport, listModels: () => list?.ids ?? null });
    if (!chosen.held && isGpt(chosen.model) && list.status !== null && ![401, 403].includes(list.status)) {
      const probe = await observe(base, chosen.model, () => probeGptModel(base, fleet.token, chosen.model), 'GPT route probe');
      if (probe?.claude) {
        chosen.held = true;
        chosen.why = `opencodex ${chosen.model} answered by ${probe.model}; holding GPT dispatch on this route`;
      } else if (failedTransport && probe?.error) {
        chosen.held = true;
        chosen.why = 'alternate GPT route failed its model probe: ' + routeResult(probe);
      }
    }
    if (chosen.held) modelHeld.add(u.id);
    else if (pacing && needsClaudeAdmission) planned += launchPoints;
    return { ...chosen, needsClaudeAdmission, routeRetry: Boolean(failedTransport) };
  };
  const reserve = (u, model) => budget(u, { model, reserve: pacing });
  return { modelOf, modelHeld, reserve };
}
