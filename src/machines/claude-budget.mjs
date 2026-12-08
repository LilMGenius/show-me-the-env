// Spend weekly percentage points, not account counts or API dollars. The quarter-hour quota guard records each
// reachable account's opening balance for the 24-hour day ending at (or a whole number of days before) its reset.
import fs from 'node:fs';
import { QUOTA_GUARD_MISMATCH } from './quota-guard-sync.mjs';

const minute = 60_000, day = 1440 * minute;
const points = (n) => Number.isFinite(n) && n >= 0 && n <= 100;
const validForecast = (at) => at === null || Number.isFinite(at);
const no = (why) => ({ ok: false, available: 0, why });
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const staleReading = () => ({ ...no('Claude quota guard reading missing or older than two passes'), staleReading: true });

// An empty *weekly* pool restricts automatic handoffs. A missing observation grants no Claude, but does not mean GPT itself is down.
export function poolDepleted(file, now = Date.now()) {
  if (!file) return false;
  try {
    const sample = json(file).hist.at(-1), at = Date.parse(sample.at);
    return now >= at && now - at <= 30 * minute && Number.isFinite(sample.drainedUntil) && sample.drainedUntil > now;
  } catch { return false; }
}

// Check weekly share without writing, or pace against a shared ledger and reserve immediately before dispatch.
// A reservation is an estimate for a whole unit, not a per-token cutoff.
export function claudeAdmission({ shareFile, ledgerFile, launchPoints, model = 'opus', minutes, pacing = true, reserve = false, now = Date.now() }) {
  const daily = pacing !== false;
  if (daily && (!shareFile || !ledgerFile || !(Number.isFinite(launchPoints) && launchPoints > 0) || !(Number.isFinite(minutes) && minutes > 0))) return no('Claude pacing needs a quota guard reading, a dispatch ledger, session minutes and positive claudeLaunchPoints');
  if (!shareFile || !(Number.isFinite(minutes) && minutes > 0)) return no('Claude weekly admission needs a quota guard reading and positive session minutes');
  const lock = ledgerFile + '.lock';
  let locked = false;
  try {
    // Exclusive mkdir serializes even two watcher processes on the leader. A crashed holder's lock fails closed.
    if (daily && reserve) { fs.mkdirSync(lock); locked = true; }
    let reading;
    try { reading = json(shareFile); }
    catch (error) {
      if (error instanceof Error && error.code === 'ENOENT') return staleReading();
      throw error;
    }
    const { last, hist } = reading;
    const sample = hist?.at(-1)?.at, sampledAt = Date.parse(sample);
    if (!Number.isFinite(sampledAt) || sampledAt > now || now - sampledAt > 30 * minute) return staleReading();
    const fable = /fable/i.test(model), deadline = now + minutes * minute;
    let available = 0, forecastHold = false, missingForecast = false;
    for (const { at, weekly, pace } of Object.values(last)) {
      if (!points(weekly) || !points(pace?.opening)) continue;
      if (!(Number.isInteger(pace.days) && pace.days >= 1 && pace.days <= 7 && Number.isFinite(pace.reset) && pace.until === pace.reset - (pace.days - 1) * day && sampledAt >= pace.until - day && now < (daily ? pace.until : pace.reset))) continue;
      const headroom = fable ? (points(pace.fable) ? Math.min(weekly, pace.fable) : 0) : weekly;
      const reachable = at === sample && pace.ready === true;
      if (!validForecast(pace.forecast?.weekly) || !validForecast(pace.forecast?.fable)) {
        if (reachable && headroom > 0 && pace.forecast === undefined) missingForecast = true;
        continue;
      }
      const cutoff = Math.min(deadline, pace.reset);
      const predictsEmpty = [pace.forecast.weekly, ...(fable ? [pace.forecast.fable] : [])].some(at => Number.isFinite(at) && at <= cutoff);
      if (reachable && headroom > 0 && predictsEmpty) forecastHold = true;
      const cap = reachable && !predictsEmpty ? headroom : 0;
      // Keep spent daily points even when a seat has no room left: CPA can concentrate use on one seat.
      available += daily ? Math.min(cap, pace.opening / pace.days - Math.max(0, pace.opening - weekly)) : cap;
    }
    if (missingForecast && available <= 0) return no(QUOTA_GUARD_MISMATCH + ': Claude allowance 0; waiting for a reading with pace.forecast');
    const forecast = forecastHold ? '; forecast reaches exhaustion within the session window' : '';
    if (!daily) return { ok: available > 0, available, why: `Claude weekly remainder ${available.toFixed(2)} points available${forecast}` };
    let receipts;
    try { receipts = json(ledgerFile); } catch (e) { if (e.code !== 'ENOENT') throw e; receipts = []; }
    if (!Array.isArray(receipts) || !receipts.every((r) => Number.isFinite(r?.points) && r.points > 0 && Number.isFinite(r.until))) return no('Claude dispatch ledger is invalid');
    // Never credit a receipt merely because time passed. Wait for the guard to have observed usage *after* the
    // session deadline. Actual burn and in-flight estimates can briefly overlap; err toward holding a unit.
    const pending = receipts.filter((r) => sampledAt <= r.until);
    available = Math.max(0, available - pending.reduce((sum, r) => sum + r.points, 0));
    const ok = launchPoints <= available;
    if (reserve && ok) {
      pending.push({ points: launchPoints, until: now + minutes * minute });
      fs.writeFileSync(ledgerFile + '.tmp', JSON.stringify(pending));
      fs.renameSync(ledgerFile + '.tmp', ledgerFile);
    }
    return { ok, available, why: `Claude daily allowance ${available.toFixed(2)} weekly points available; ${launchPoints} requested${forecast}` };
  } catch (e) {
    const action = daily ? 'pacing could not read or reserve the shared budget' : 'weekly admission could not read the shared budget';
    return no('Claude ' + action + ' (' + (e.code ?? e.name) + ')');
  } finally {
    if (locked) fs.rmdirSync(lock);
  }
}
