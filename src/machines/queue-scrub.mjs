// A landing stamp and a leader ref are both required. The runner checks that the folder still matches before removing it.
import path from 'node:path';
import { carryRef, rescueRef } from './carry.mjs';
import { readSessionVerdict, saveRunnerLanding } from './queue-results.mjs';

const SCRUB_LIMIT = 3; // Like result collection, bound how many old sessions a pass can process.

export async function scrubLanded({ fleet, state, units, loads, io, attempts, hasCheckout, say, save }) {
  if (!io.scrubSession || !io.gitResult) return;
  const launches = [...Object.entries(state.launched), ...Object.entries(state.cut ?? {}).flatMap(([id, cuts]) => cuts.map((l) => [id, l]))];
  const candidates = [];
  for (const [id, l] of launches) {
    const { name, host } = l;
    const runner = fleet.runners.find((r) => r.id === host);
    if (!l.ended || l.rejected || l.scrubbed || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(name ?? '') || !runner || runner.leader || !loads[host] || loads[host].names.includes(name)) continue;
    const unit = units[id];
    const repo = unit?.base?.split('@')[0] || unit?.repository;
    if (!repo || !hasCheckout(repo)) continue;
    try {
      const verdict = readSessionVerdict(fleet.resultsDir, name);
      if (verdict === 'landed' || (!verdict && io.runnerVerdict)) candidates.push({ l, runner, repo, verdict });
    } catch (e) {
      if (attempts.get(name)?.reason !== e.code) say('scrub kept ' + name + ' on ' + host + ': the leader verdict could not be read');
      attempts.set(name, { at: Date.now(), reason: e.code });
    }
  }
  candidates.sort((a, b) => (attempts.get(a.l.name)?.at ?? -1) - (attempts.get(b.l.name)?.at ?? -1));
  for (const { l, runner, repo, verdict } of candidates.slice(0, SCRUB_LIMIT)) {
    const { name, host } = l;
    let result;
    try {
      const dir = path.join(fleet.workspace, repo);
      const tips = new Set();
      for (const ref of [carryRef(name), rescueRef(name)]) {
        const r = await io.gitResult(dir, ['rev-parse', '--verify', '--quiet', ref + '^{commit}']);
        const tip = r.out.trim();
        if (r.ok && /^[0-9a-f]{40}$/.test(tip)) tips.add(tip);
      }
      if (tips.size) {
        const request = { name, tips: [...tips] };
        const stamped = verdict ? readSessionVerdict(fleet.resultsDir, name) === 'landed'
          : saveRunnerLanding(fleet.resultsDir, name, (await io.runnerVerdict(fleet, runner, request)).verdict);
        if (stamped) result = await io.scrubSession(fleet, runner, request);
      } else if (verdict) result = { kept: 'no carry or rescue ref in the leader checkout' };
    } catch {
      result = { kept: 'the carry, verdict, or runner cleanup could not be checked' };
    }
    if (result?.removed || result?.missing) {
      l.scrubbed = new Date().toISOString();
      save();
      if (result.removed) say('scrubbed ' + name + ' on ' + host);
      attempts.delete(name);
    } else {
      const reason = result?.kept;
      if (reason && attempts.get(name)?.reason !== reason) say('scrub kept ' + name + ' on ' + host + ': ' + reason);
      attempts.set(name, { at: Date.now(), reason });
    }
  }
}
