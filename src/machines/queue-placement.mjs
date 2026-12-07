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

const negativeMentions = /\b(?:except|exclud(?:e|ing)|not|skip)(?:\s+on)?\s+([\w.-]+(?:\s+(?:or|and)\s+[\w.-]+)*)|([\w.-]+)\s*(?:\bexcluded\b|제외)/gi;
const excludedIn = (text) => namesIn([...String(text ?? '').matchAll(negativeMentions)].map((match) => match[1] ?? match[2]).join(' '));
const nonblank = (value) => typeof value === 'string' && value.trim().length > 0;

function readExclusions(u, { runners, loads }) {
  const excluded = new Set(), warnings = [];
  for (const key of ['machineClass', 'startNow']) {
    const names = excludedIn(u[key]);
    if (runners.some((r) => namesRunner(names, r))) {
      warnings.push(key + ' looks like a runner exclusion; move it to notOn with a reason and release condition');
    }
  }
  if (warnings.length) return { excluded, warnings, blocked: true };
  if (!Object.hasOwn(u, 'notOn')) return { excluded, warnings };
  if (!Array.isArray(u.notOn)) return { excluded, warnings: ['notOn must be an array'], blocked: true };
  for (const entry of u.notOn) {
    const runner = typeof entry === 'string' ? entry : entry?.runner;
    if (!nonblank(runner)) return { excluded, warnings: [...warnings, 'notOn entry must name a runner'], blocked: true };
    const names = new Set([runner.trim().toLowerCase()]);
    const matches = runners.filter((r) => namesRunner(names, r));
    const condition = entry?.until;
    const healthy = condition?.healthy === true && condition.skill === undefined;
    const skill = nonblank(condition?.skill) && condition.healthy === undefined;
    const missing = [!nonblank(entry?.reason) && 'reason', !(healthy || skill) && 'release condition'].filter(Boolean);
    if (missing.length) warnings.push('notOn ' + runner + ' is missing a valid ' + missing.join(' and '));
    if (!matches.length) warnings.push('notOn names no configured runner: ' + runner);
    for (const r of matches) {
      const load = loads?.[r.id];
      const released = !missing.length && acceptsQueueUnits(r) && (healthy ? Boolean(load) : load?.skills?.has(condition.skill));
      if (!released) excluded.add(r.id);
    }
  }
  return { excluded, warnings };
}

// Resolve constraints against the whole fleet before filtering unavailable runners: a full,
// draining or down runner named in machineClass must not turn a restricted row into an unrestricted one.
export function placementFor(u, { runners, free, place = {}, loads }) {
  const { excluded, warnings, blocked } = readExclusions(u, { runners, loads });
  if (blocked) return { candidates: [], warnings };
  const classNames = namesIn(u.machineClass);
  const named = runners.filter((r) => namesRunner(classNames, r));
  const gpu = classNames.has('gpu');
  if (!gpu && named.length > 1) {
    const omitted = runners.filter((r) => !r.leader && !named.includes(r) && !excluded.has(r.id));
    if (omitted.length) warnings.push('machineClass omits ' + omitted.map((r) => r.id).join(', ') + '; temporary exclusions belong in notOn');
  }
  return { ...orderedPlacement(u, { runners, free, place, excluded, named, gpu }), warnings };
}

function orderedPlacement(u, { runners, free, place, excluded, named, gpu }) {
  if (Object.hasOwn(place, u.id)) {
    const placed = runners.find((r) => r.id === place[u.id]);
    if (!placed || placed.leader || placed.drain) return { candidates: [] };
    if (excluded.has(placed.id)) return { candidates: [], wait: '--place names ' + placed.id + ', excluded by notOn' };
    if (!placed.down) return { candidates: [placed.id] };
    // The existing --place health fallback still observes the row's constraints.
  }
  const visual = gpu || isVisual(u);
  const eligible = (named.length ? named : runners).filter((r) =>
    acceptsQueueUnits(r) && !excluded.has(r.id) && (!gpu || r.gpu) && !(r.avoidVisual && visual));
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
