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
const excludedIn = (text) => namesIn([...String(text ?? '').matchAll(negativeMentions)].map((m) => m[1] ?? m[2]).join(' '));
const nonblank = (value) => typeof value === 'string' && value.trim().length > 0;
const exclusionName = (entry) => typeof entry === 'string' ? entry : entry?.runner;

export function notOnFault(notOn) {
  if (notOn === undefined) return null;
  if (!Array.isArray(notOn)) return 'notOn must be an array of runner names or exclusion objects';
  if (notOn.some((entry) => !nonblank(exclusionName(entry)))) return 'each notOn entry must name a runner';
  return null;
}

function runnerExclusions(entries, { runners, loads }, warnings) {
  const excluded = new Set();
  for (const entry of entries) {
    const name = exclusionName(entry).trim();
    const names = new Set([name.toLowerCase()]);
    const matches = runners.filter((r) => namesRunner(names, r));
    const until = entry?.until;
    const singleCondition = until && typeof until === 'object' && Object.keys(until).length === 1;
    const healthy = singleCondition && until.healthy === true;
    const skill = singleCondition && nonblank(until.skill) ? until.skill.trim() : null;
    const missing = [!nonblank(entry?.why ?? entry?.reason) && 'reason', !(healthy || skill) && 'release condition'].filter(Boolean);
    if (missing.length) warnings.push('notOn ' + name + ' is missing a valid ' + missing.join(' and '));
    if (!matches.length) warnings.push('notOn names no configured runner: ' + name);
    for (const r of matches) {
      const load = loads[r.id];
      const released = !missing.length && acceptsQueueUnits(r) && (healthy ? Boolean(load) : load?.skills?.has(skill));
      if (!released) excluded.add(r.id);
    }
  }
  return excluded;
}

// Resolve row constraints against the whole fleet before filtering unavailable runners: a full,
// draining or down runner named in machineClass must not turn a restricted row into an unrestricted one.
export function placementFor(u, { runners, free, place = {}, loads = {} }) {
  const fault = notOnFault(u.notOn);
  if (fault) return { candidates: [], warnings: [fault] };
  const warnings = [];
  for (const field of ['machineClass', 'startNow']) {
    const names = excludedIn(u[field]);
    if (runners.some((r) => namesRunner(names, r))) warnings.push(field + ' looks like a runner exclusion; use notOn with a reason and release condition');
  }
  if (warnings.length) return { candidates: [], warnings };
  const excluded = runnerExclusions(u.notOn ?? [], { runners, loads }, warnings);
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
