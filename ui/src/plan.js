// A plan as the ledger draws it. rows are the lines its digest covers that will run; outside are the
// lines it reports and leaves out, each with the engine's reason. A row's detail is a value (a pin,
// a list entry, an archive file) and its note is the engine's prose. undrawn names any part of the
// digest's object this screen has no row for: such a plan offers no approval, only the plan the CLI
// prints, since a person must not approve a line they were never shown.
import { loadKind, OPERATION, OUTSIDE, REQUIRES, toolHere } from "./vocab.js"

const SAVE_KEYS = new Set(["digest", "changes", "pinChanges", "listChanges", "listsSkipped", "authRequirements", "conflicts", "refused", "failures"])
const LOAD_KEYS = new Set(["digest", "actions"])
const ACTION_KEYS = new Set(["actionId", "adapterId", "operation", "target", "requires", "blocked", "archive"])

const filled = (v) => v != null && !(Array.isArray(v) && v.length === 0)
const extra = (obj, known) => Object.keys(obj ?? {}).filter((k) => !known.has(k) && filled(obj[k]))
// A list entry as the digest holds it: a string as it is, an object (a keepRunning program) whole.
const entryText = (v) => (v !== null && typeof v === "object" ? JSON.stringify(v) : String(v))

export function savePlan(report) {
  const pv = report.preview
  const rows = [
    ...pv.changes.map((c) => ({ kind: "file", resource: c.path, change: c.after === null ? "remove" : c.before === null ? "add" : "update" })),
    ...pv.pinChanges.map((t) => ({ kind: "pin", resource: t.id, change: "pin", detail: t.from + " → " + t.to })),
    ...pv.listChanges.flatMap((l) => [
      ...l.removed.map((v) => ({ kind: "list", resource: l.key, change: "remove", detail: entryText(v) })),
      ...l.added.map((v) => ({ kind: "list", resource: l.key, change: "add", detail: entryText(v) })),
    ]),
  ]
  const outside = [
    ...(pv.listsSkipped ?? []).map((s) => ({ kind: "list", resource: s.key, why: OUTSIDE.skipped, note: s.reason })),
    ...pv.authRequirements.map((a) => ({ kind: a.adapterId === "gpg" ? "key" : "file", resource: a.repo, why: OUTSIDE.login, note: "sign in on the target machine" })),
    ...pv.conflicts.map((c) => ({ kind: "file", resource: c.repo, why: OUTSIDE.conflict, note: c.reason })),
    ...pv.refused.map((r) => ({ kind: "file", resource: r.repo, why: OUTSIDE.refused, note: r.reason })),
    ...pv.failures.map((f) => ({ kind: "file", resource: f.repo, why: OUTSIDE.failed, note: f.reason })),
  ]
  return finish(report, pv.digest, rows, [], outside, extra(pv, SAVE_KEYS))
}

export function loadPlan(report, doctor) {
  const plan = report.plan
  const tools = new Map((doctor?.inventory?.tools ?? []).map((t) => [t.id, t]))
  const failures = new Map((doctor?.inventory?.failures ?? []).map((f) => [f.id, f.message]))
  const row = (a) => {
    const kind = loadKind(a.adapterId)
    const here = kind === "tool" ? toolHere(tools.get(a.adapterId), failures.get(a.adapterId)) : null
    return { kind, resource: a.target, change: OPERATION[a.operation] ?? a.operation, detail: a.archive ? "from " + a.archive.file : undefined, note: REQUIRES[a.requires], here }
  }
  const rows = plan.actions.filter((a) => !a.blocked).map(row)
  const blocked = plan.actions.filter((a) => a.blocked).map((a) => ({ ...row(a), why: OUTSIDE.blocked, note: a.blocked.reason }))
  // What the load found beside its changes (check, docs/LOAD-RESULT.md). A blocked line already gives its reason.
  const { missing = [], unread = [], unsupported = [], separate = [], restart = [] } = report.check ?? {}
  const listed = new Set(blocked.map((r) => r.resource))
  const notes = [
    ...missing.map((m) => ({ kind: "file", resource: m, why: OUTSIDE.missing })),
    ...unread.filter((u) => !listed.has(u.target)).map((u) => ({ kind: "list", resource: u.target, why: OUTSIDE.unread, note: u.reason })),
    ...unsupported.map((u) => ({ kind: "list", resource: u.target, why: OUTSIDE.unsupported, note: u.reason })),
    ...separate.map((s) => ({ kind: "list", resource: s.target, why: OUTSIDE.separate, note: s.reason })),
    ...(report.lists ?? []).filter((l) => l.skipped?.length).map((l) => ({ kind: "list", resource: l.key, why: OUTSIDE.left, detail: l.skipped.join(", ") })),
    ...(report.derived ?? []).map((d) => ({ kind: "file", resource: d.repo, why: OUTSIDE.derived, note: d.owner + " makes it again on this machine" })),
  ]
  const undrawn = [...extra(plan, LOAD_KEYS), ...new Set(plan.actions.flatMap((a) => extra(a, ACTION_KEYS)))]
  // restart: what waits for one. idle: there is no change to approve, whatever else was found.
  return { ...finish(report, plan.digest, rows, blocked, notes, undrawn), restart, idle: plan.actions.length === 0 }
}

// blocked lines are in the digest and will not run; notes are reported beside the digest, not in it.
function finish(report, digest, rows, blocked, notes, undrawn) {
  return {
    status: report.status,
    digest,
    rows,
    outside: [...blocked, ...notes],
    covered: rows.length + blocked.length,
    blocked: blocked.length,
    undrawn,
    approvable: report.status === "needs-consent" && undrawn.length === 0,
    next: report.next ?? null,
    lines: report.lines ?? [],
    snapshot: report.snapshot ?? null,
    report,
  }
}

// The command line the engine names (an argument list), quoted the way the CLI prints it.
export const commandLine = (argv) => argv.map((a) => (/[\s"']/.test(a) ? '"' + a.replaceAll('"', '\\"') + '"' : a)).join(" ")

// Rows grouped by kind in the given order, kinds the order does not name last.
export function groups(rows, order) {
  const by = new Map(order.map((k) => [k, []]))
  for (const r of rows) {
    if (!by.has(r.kind)) by.set(r.kind, [])
    by.get(r.kind).push(r)
  }
  return [...by].filter(([, list]) => list.length)
}

// What the engine says about a read it could not do: its error, else its lines.
export const engineSentence = (body) => body?.error ?? (body?.lines?.length ? body.lines.join("; ") : null)
