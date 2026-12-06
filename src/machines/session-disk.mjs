// Seven completed sessions retained at most 0.78 GiB each on one runner.
// Use the 8 GiB interim allowance for in-flight writes and Linux checks pending a
// per-check volume delta. Accumulated Docker volumes are not a per-session cost.
export const DEFAULT_SESSION_RESERVE_GB = 8;

// Count new sessions the same disk reading can support, including earlier picks in the pass.
export function diskRoom({ diskFreeGB, running }, runner, defaults = {}) {
  const floor = runner.minFreeGB ?? defaults.minFreeGB;
  const reserve = runner.sessionReserveGB ?? defaults.sessionReserveGB ?? DEFAULT_SESSION_RESERVE_GB;
  const required = (sessions) => floor + reserve * sessions;
  if (!Number.isFinite(diskFreeGB) || !(diskFreeGB >= required(running + 1))) return 0;
  if (reserve === 0) return Infinity;

  // Check the estimated count against the actual threshold to preserve equality with fractional settings.
  const total = Math.floor((diskFreeGB - floor) / reserve);
  if (diskFreeGB >= required(total + 1)) return total + 1 - running;
  return total - running - (diskFreeGB < required(total) ? 1 : 0);
}
