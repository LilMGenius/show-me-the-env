import { isVisual } from './model-pick.mjs';

export const LEADER_ROLE = /\bleader\b/i;
export const acceptsQueueUnits = (r) => !r.leader && !r.drain && !r.down;
export const forRunners = (u) => u.machineClass !== 'leader' && !/leader lane/.test(u.startNow ?? '');

// Hostnames and runner IDs are whole words, including their internal dots and hyphens.
const namesIn = (text) => new Set(String(text ?? '').toLowerCase().match(/[\w-]+(?:\.[\w-]+)*/g));
const namesRunner = (names, { id, machine }) => names.has(String(id).toLowerCase()) || names.has(String(machine ?? '').toLowerCase());
// Preserve the leader guard for names in free-form text, including a short name in a dotted hostname.
const namesWord = (text, name) => new RegExp('(?<![\\w-])' + String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])', 'i').test(String(text ?? ''));

export function leaderPlacement(u, runners, place = {}, leaders = []) {
  const placed = runners.find((r) => r.id === place[u.id]);
  if (placed?.leader) return '--place names ' + placed.id + ', the leader (' + placed.leader + ')';
  const names = [...leaders, ...runners.filter((r) => r.leader).flatMap((r) => [r.id, r.machine])].filter((n) => n && !LEADER_ROLE.test(String(n)));
  for (const [text, what] of [[u.machineClass, 'its machineClass'], [u.startNow, 'its start note']]) {
    const hit = names.find((n) => namesWord(text, n));
    if (hit) return what + ' names ' + hit + ', the leader';
  }
  return null;
}

// Resolve row constraints against the whole fleet before filtering unavailable runners: a full,
// draining or down runner named in machineClass must not turn a restricted row into an unrestricted one.
export function placementFor(u, { runners, free, place = {} }) {
  const excluded = new Set((u.notOn ?? []).map((name) => name.trim().toLowerCase()));
  if (Object.hasOwn(place, u.id)) {
    const placed = runners.find((r) => r.id === place[u.id]);
    if (!placed || placed.leader || placed.drain) return { candidates: [] };
    if (namesRunner(excluded, placed)) return { candidates: [], wait: '--place names ' + placed.id + ', excluded by notOn' };
    if (!placed.down) return { candidates: [placed.id] };
    // The existing --place health fallback still observes the row's constraints.
  }
  const classNames = namesIn(u.machineClass);
  const named = runners.filter((r) => namesRunner(classNames, r));
  const gpu = classNames.has('gpu');
  const visual = gpu || isVisual(u);
  const eligible = (named.length ? named : runners).filter((r) =>
    acceptsQueueUnits(r) && !namesRunner(excluded, r) && (!gpu || r.gpu) && !(r.avoidVisual && visual));
  if (named.length && !eligible.some((r) => free[r.id] > 0)) {
    const wait = 'machineClass restricts this unit to ' + named.map((r) => r.id).join(', ') + '; '
      + (eligible.length ? 'no free slot' : 'no eligible runner');
    return { candidates: eligible.map((r) => r.id), wait };
  }
  if (!gpu) {
    const preferred = eligible.find((r) => (u.startNow ?? '').includes(r.machine));
    if (preferred && free[preferred.id] > 0) return { candidates: [preferred.id] };
  }
  const candidates = eligible.map((r) => r.id);
  return { candidates: gpu ? candidates : candidates.sort((a, b) => free[b] - free[a]) };
}

export const candidatesFor = (unit, runners, free, place) => placementFor(unit, { runners, free, place }).candidates;
