// Count one load observation per watcher pass, not one failure per SSH call or per session.
const FAILURES_TO_DOWN = 2;
const DOWN_MS = 10 * 60_000;

export async function probeRunners(fleet, previous = {}, { readLoads, shadow, countFailure }) {
  const before = Date.now();
  const down = new Set(fleet.runners.filter(({ id }) => Object.hasOwn(previous, id) && previous[id].downUntil > before).map(({ id }) => id));
  const polled = fleet.runners.filter(({ id }) => !down.has(id));
  const readings = polled.length ? await readLoads({ ...fleet, runners: polled }, { lower: !shadow }) : {};
  const loads = Object.fromEntries(fleet.runners.map(({ id }) => [id, !down.has(id) && Object.hasOwn(readings, id) ? readings[id] : null]));
  const health = new Map([...down].map((id) => [id, previous[id]]));
  const notes = [];
  const now = Date.now();
  for (const { id } of polled) {
    if (loads[id]) continue;
    const prior = Object.hasOwn(previous, id) ? previous[id] : null;
    if (shadow || !countFailure) {
      if (prior) health.set(id, prior);
      if (prior?.downUntil) down.add(id);
      continue;
    }
    const failures = Math.min(FAILURES_TO_DOWN, (prior?.failures ?? 0) + 1);
    const downUntil = failures >= FAILURES_TO_DOWN ? now + DOWN_MS : null;
    health.set(id, { failures, downUntil });
    if (!downUntil) continue;
    down.add(id);
    const reason = prior?.downUntil ? 'still no load response on retry' : 'no load response in two consecutive watcher passes';
    notes.push('runner ' + id + ' down until ' + new Date(downUntil).toISOString() + ': ' + reason);
  }
  return { loads, down, health: Object.fromEntries(health), notes };
}
