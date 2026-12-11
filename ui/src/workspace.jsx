// The first screen: the difference ledger for the chosen direction, its one approval after the last
// line, and the plan sheet beside it. It opens on Load, what the profile would bring onto this
// machine. Both plans are read at once, so each direction shows its count before it is chosen.
// An approval sends the digest the sheet shows; a plan that changed since (409) replaces the ledger
// and writes nothing, and a failure (422) shows the engine's own lines. A load may name a scope of
// the profile, as agenv load --scope does; its plan and its approval both carry it.
import { useEffect, useRef, useState } from "preact/hooks"
import { ApiError, apply, read } from "./api.js"
import { Ledger } from "./ledger.jsx"
import { engineSentence, loadPlan, savePlan } from "./plan.js"
import { Approval, Sheet } from "./sheet.jsx"
import { useRead } from "./ui.jsx"

const DIRECTIONS = {
  save: { read: "/api/save/preview", apply: "/api/save/apply", label: "Save to profile", what: "the save preview" },
  load: { read: "/api/load/plan", apply: "/api/load/apply", label: "Load from profile", what: "the load plan" },
}

// A report holds a plan the ledger can draw when it carries the preview or plan object.
const model = (dir, report, doctor) => (dir === "save" ? (report?.preview ? savePlan(report) : null) : report?.plan ? loadPlan(report, doctor) : null)
// With the server gone, the last plan read stays on the screen (dimmed by the page) instead of a
// failure, when it was read for the same scope; a plan for another scope is not this read's.
const keep = (old, next) => (next.phase === "failed" && next.error.kind === "offline" && old.report && old.scope === next.scope ? { ...old, phase: "done" } : next)

// The ledger is unknown, and nothing in it counts as matching, when doctor could not read this machine
// or the plan could not be read; the sentence is the engine's (or the server's) own.
function unknownOf(status, what, read) {
  if (status.phase === "failed") return "doctor could not run: " + status.error.message
  if (status.data?.status === "unavailable") return "doctor could not run: " + engineSentence(status.data)
  if (read.phase === "failed") return what + " could not be read: " + read.error.message
  return null
}

export function Workspace({ session, status, stopped }) {
  const doctor = status.data
  const [dir, setDir] = useState("load")
  const [scope, setScope] = useState(null)
  const scopes = useRead("/api/load/scopes")
  const [reads, setReads] = useState({ save: { phase: "reading" }, load: { phase: "reading" } })
  const [outcome, setOutcome] = useState(null)
  const [applying, setApplying] = useState(false)
  // Each direction's latest read wins: Read again may start over while a slow read is still out.
  const generation = useRef({ save: 0, load: 0 })
  const settle = (d, gen, next) => { if (generation.current[d] === gen) setReads((r) => ({ ...r, [d]: keep(r[d], next) })) }

  const pathOf = (d, s) => DIRECTIONS[d].read + (d === "load" && s ? "?scope=" + encodeURIComponent(s) : "")
  // Each load read keeps the scope it was made for; a save has none.
  const scopeOf = (d, s) => (d === "load" ? s ?? null : null)
  const readOne = (d, s = scope) => read(pathOf(d, s)).then((report) => ({ phase: "done", report, at: new Date(), scope: scopeOf(d, s) }), (error) => ({ phase: "failed", error, at: new Date(), scope: scopeOf(d, s) }))
  const readAll = async (withStatus) => {
    const gens = { save: ++generation.current.save, load: ++generation.current.load }
    setReads((r) => ({ save: { ...r.save, phase: "reading" }, load: { ...r.load, phase: "reading" } }))
    if (withStatus) { status.reload(); scopes.reload() }
    await Promise.all(["save", "load"].map((d) => readOne(d).then((next) => settle(d, gens[d], next))))
  }
  useEffect(() => { readAll() }, [])
  const scopeTo = async (s) => {
    setScope(s)
    setOutcome(null)
    const gen = ++generation.current.load
    setReads((r) => ({ ...r, load: { ...r.load, phase: "reading" } }))
    settle("load", gen, await readOne("load", s))
  }

  const choose = (d) => { setDir(d); setOutcome(null) }
  // A load plan counts only for the scope it was read for: while another scope's plan is read, nothing
  // of the earlier one is drawn, counted or offered for approval. Its rows also wait for the first read
  // of the scope list above them, so they are not pushed down when the list arrives.
  const shown = (d) => (d === "load" && (reads.load.scope !== (scope ?? null) || (scopes.phase === "reading" && !scopes.data)) ? { phase: "reading" } : reads[d])
  const current = shown(dir)
  const unknown = unknownOf(status, DIRECTIONS[dir].what, current)
  const plan = unknown ? null : model(dir, current.report, doctor)
  // While the plan is read again after a receipt, the digest that receipt applied is done: it is not
  // offered for approval or shown as not approved under its own receipt.
  const offered = outcome?.kind === "receipt" && outcome.dir === dir && current.phase === "reading" && plan?.digest === outcome.digest ? null : plan

  const approve = async () => {
    const shown = plan.digest
    setApplying(true)
    try {
      const result = await apply(DIRECTIONS[dir].apply, dir === "load" && scope ? { digest: shown, scope } : { digest: shown })
      setOutcome({ kind: "receipt", dir, result, digest: shown })
      setApplying(false)
      // The step that sent the digest ends with the engine's answer; the plan is read again behind it.
      readAll(true)
    } catch (e) {
      setApplying(false)
      if (e instanceof ApiError && e.kind === "stale" && e.body) {
        generation.current[dir]++
        setReads((r) => ({ ...r, [dir]: { phase: "done", report: e.body, at: new Date(), scope: scopeOf(dir, scope) } }))
        setOutcome({ kind: "stale", dir, digest: shown, at: new Date() })
      } else {
        // A failed apply may have written some steps, so the plan is read again under the failure.
        setOutcome({ kind: "failed", dir, error: e, result: e.body, digest: shown })
        if (e.kind !== "offline") readAll(true)
      }
    }
  }

  return (
    <div class="work">
      <Ledger
        session={session}
        doctor={doctor}
        checking={status.phase === "reading" && !doctor}
        directions={Object.entries(DIRECTIONS).map(([id, d]) => ({ id, label: d.label, count: unknownOf(status, d.what, shown(id)) ? undefined : model(id, shown(id).report, doctor)?.covered }))}
        dir={dir}
        what={DIRECTIONS[dir].what}
        read={current}
        plan={plan}
        unknown={unknown}
        reading={reads.save.phase === "reading" || reads.load.phase === "reading"}
        onChoose={choose}
        locked={applying}
        scope={dir === "load" ? scope : undefined}
        scopes={scopes}
        onScope={scopeTo}
        onReadAgain={() => { setOutcome(null); readAll(true) }}
        stale={outcome?.kind === "stale" && outcome.dir === dir ? outcome : null}
        approval={<Approval session={session} dir={dir} scope={dir === "load" ? scope : null} read={current} plan={offered} stopped={stopped} onApprove={approve} />}
      />
      <Sheet key={dir} session={session} dir={dir} scope={dir === "load" ? scope : null} read={current} plan={offered} outcome={outcome?.dir === dir ? outcome : null} />
    </div>
  )
}
