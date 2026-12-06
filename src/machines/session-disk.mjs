// A disk-full incident found 101.4 GB of Docker volumes with two active sessions.
// Round 101.4 / 2 up as a conservative starting allowance, not a measured per-build delta.
export const DEFAULT_SESSION_RESERVE_GB = 51;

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
