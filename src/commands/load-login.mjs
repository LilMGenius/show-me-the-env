// agenv load --recover-login: which sign-ins and browsers a load reviews once its restore is done, and what
// it found of each. docs/SIGN-IN.md owns the steps.
import { restoreBrowsers } from '../browser-restore.mjs';
import { digest } from '../canonical.mjs';
import { checkAgentAccounts, recoverProviders } from '../profiles/accounts.mjs';
import { EXIT, worstExit } from '../schema.mjs';
import { UsageError } from './context.mjs';

// providers are the checks of the Windows CLIs the profile selects, agents the selected agents whose account can be
// read without a model request, browsers the ones the profile lists settings or extensions for.
export function planLogin({ whole, scopedLists, lists, select, providers }) {
  const agents = select.filter((id) => id === 'codex' || id === 'claude-code');
  const browserPlan = whole.chromeExtensions || whole.edgeExtensions || whole.browserSettings
    ? restoreBrowsers({ profile: whole, only: scopedLists, lists, declaredOnly: true }) : null;
  const browsers = browserPlan?.browsers.length ? browserPlan.browsers : [];
  if (!providers.length && !agents.length && !browsers.length) {
    throw new UsageError('--recover-login needs a selected agent, browser or supported Windows CLI');
  }
  const names = providers.map((check) => check.at(-1));
  return { providers, agents, browsers, browserLines: browserPlan?.lines ?? [], accounts: [...names, ...agents],
    review: browsers.length ? { browserRecovery: { status: browserPlan.status, browsers } } : {},
    lines: [
      ...(names.length ? ['After restore, check and open missing sign-ins on the Windows desktop for ' + names.join(', ')] : []),
      ...(agents.length ? ['Check sign-in status without model requests: ' + agents.join(', ')] : []),
      ...(browsers.length ? browserPlan.lines : []),
    ] };
}

// The digest a person approves covers the sign-ins beside the plan.
export const approvalDigest = (planned, { providers, agents, browsers }) => digest({ plan: planned.digest, recovery: providers, agents, browsers });

// restored is what the apply answered; anything the sign-ins still ask for joins it.
export async function recoverLogins({ providers, agents, browsers, browserLines, accounts }, restored, { changed, ctx, m }) {
  const loginRecovery = providers.length ? await recoverProviders(providers, ctx, m.signal) : [];
  if (agents.length && !m.signal?.aborted) loginRecovery.push(...await checkAgentAccounts(agents, m));
  const verified = loginRecovery.length === accounts.length && loginRecovery.every((r) => r.verified);
  const exitCode = worstExit([restored.exitCode, m.signal?.aborted ? EXIT.cancelled : !verified ? EXIT.failure : browsers.length ? EXIT.userAction : EXIT.ok]);
  const lines = loginRecovery.map(({ provider, verified, ...states }) => provider + (verified ? ' verified ' : ' unverified ') + Object.entries(states).map(([session, state]) => session + '=' + state).join(' '));
  const status = exitCode === EXIT.userAction ? 'needs-consent' : exitCode ? 'failed' : changed ? 'changed' : 'satisfied';
  return { ...restored, status, exitCode, loginRecovery, lines: [...restored.lines, ...lines, ...browserLines] };
}
