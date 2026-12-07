import { isVisual } from './model-pick.mjs';

export const LEADER_ROLE = /\bleader\b/i;
export const acceptsQueueUnits = (r) => !r.leader && !r.drain && !r.down;
export const forRunners = (u) => u.machineClass !== 'leader' && !/leader lane/.test(u.startNow ?? '');

// Hostnames and runner IDs are whole words, including their internal dots and hyphens.
const runnerName = /[\w-]+(?:\.[\w-]+)*/g;
const namesIn = (text) => new Set(String(text ?? '').toLowerCase().match(runnerName));
const namesRunner = (names, { id, machine }) => names.has(String(id).toLowerCase()) || names.has(String(machine ?? '').toLowerCase());
const hasText = (value) => typeof value === 'string' && Boolean(value.trim());
const exclusionOf = (entry) => typeof entry === 'string' ? { machine: entry } : entry;
export const validNotOn = (entries) => entries === undefined ||
  (Array.isArray(entries) && entries.every((entry) => hasText(exclusionOf(entry)?.machine)));

const isoTime = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/i;

function exclusionRelease(until, runners, { incidents, now }) {
  if (!hasText(until)) return { problem: 'until' };
  const condition = until.trim();
  if (/^\d{4}-\d{2}-\d{2}(?:T|$)/i.test(condition)) {
    const time = Date.parse(condition);
    const day = Date.parse(condition.slice(0, 10));
    if (!isoTime.test(condition) || !Number.isFinite(time) || !Number.isFinite(day) ||
        new Date(day).toISOString().slice(0, 10) !== condition.slice(0, 10)) return { problem: 'a valid until' };
    return { released: time <= now };
  }
  if (condition.startsWith('drain:')) {
    const name = new Set([condition.slice('drain:'.length).toLowerCase()]);
    const named = runners.filter((runner) => namesRunner(name, runner));
    return named.length ? { released: !named.some((runner) => runner.drain) } : { problem: 'an until naming a configured drain' };
  }
  return { released: !Object.hasOwn(incidents, condition) || incidents[condition] !== true };
}

function exclusionsFor(u, runners, { incidents = {}, now = Date.now() } = {}) {
  const excluded = new Set(), problems = [];
  for (const entry of u.notOn ?? []) {
    const { machine, why, until } = exclusionOf(entry);
    const name = machine.trim();
    const { released, problem } = exclusionRelease(until, runners, { incidents, now });
    const needed = [!hasText(why) && 'why', problem].filter(Boolean);
    if (needed.length) problems.push('notOn entry ' + JSON.stringify(name) + ' needs ' + needed.join(' and '));
    if (!released) excluded.add(name.toLowerCase());
  }
  return { excluded, problems };
}

function negatedNames(text) {
  const note = String(text ?? '').toLowerCase();
  const names = new Set();
  for (const { 0: name, index } of note.matchAll(runnerName)) {
    if (/(?:^|[^\w.-])not\s+(?:on\s+)?["'`]?$/i.test(note.slice(0, index)) ||
        /^["'`]?\s+제외(?![\p{L}\p{N}_])/u.test(note.slice(index + name.length))) names.add(name);
  }
  return names;
}

export function exclusionWarning(u, runners, exclusions) {
  const { problems } = exclusionsFor(u, runners, exclusions);
  const classNames = namesIn(u.machineClass);
  const configured = runners.filter((r) => !r.leader);
  const omitted = configured.filter((r) => !namesRunner(classNames, r));
  if (configured.length >= 3 && omitted.length === 1) problems.push('machineClass omits ' + omitted[0].id);
  const negated = negatedNames(u.startNow);
  const inProse = runners.filter((r) => namesRunner(negated, r));
  if (inProse.length) problems.push('startNow excludes ' + inProse.map((r) => r.id).join(', ') + ' in prose');
  return problems.length ? problems.join('; ') + '; use notOn entries with why and until' : null;
}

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
export function placementFor(u, { runners, free, place = {}, exclusions }) {
  const { excluded } = exclusionsFor(u, runners, exclusions);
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
    const negated = negatedNames(u.startNow);
    const preferred = eligible.find((r) => (u.startNow ?? '').includes(r.machine) && !namesRunner(negated, r));
    if (preferred && free[preferred.id] > 0) return { candidates: [preferred.id] };
  }
  const candidates = eligible.map((r) => r.id);
  return { candidates: gpu ? candidates : candidates.sort((a, b) => free[b] - free[a]) };
}

export const candidatesFor = (unit, runners, free, place) => placementFor(unit, { runners, free, place }).candidates;
