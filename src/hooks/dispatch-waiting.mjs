// Kept out of dispatch-plan.mjs, which is built into the hook server: a change here replaces no running server.
import { dispatchGroups, isDispatchHook } from './dispatch-groups.mjs';
import { declaredHooks } from './dispatch-plan.mjs';
import { readApprovals } from './dispatch-trust.mjs';

// What the switch would take from Codex once the dispatcher is on, as one line that changes with every approval, or null when there
// is nothing to take: a person approved all of the dispatcher's hooks, yet Codex still runs other hooks they approved. It reads files
// alone, so it can be asked every minute, and only the switch it leads to asks Codex whether an approval still holds.
export function waitingHooks(codexHome, toml) {
  const approvals = readApprovals(toml);
  const approved = [...declaredHooks(codexHome, toml)].filter(({ key }) => approvals.get(key)?.trusted_hash && approvals.get(key).enabled !== false);
  const own = approved.filter(({ hook }) => isDispatchHook(hook));
  const waiting = approved.filter(({ hook }) => hook.type === 'command' && !hook.async);
  if (own.length !== Object.keys(dispatchGroups()).length || !waiting.length) return null;
  return 'hooks to take from Codex: ' + [...own, ...waiting].map(({ key }) => key + ' ' + approvals.get(key).trusted_hash).join(', ');
}
