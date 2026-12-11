// The first screen: the difference ledger for the chosen direction and the plan sheet that holds its
// one approval. Both plans are read at once, so each direction shows its count before it is chosen.
// An approval sends the digest the sheet shows; a plan that changed since (409) replaces the ledger
// and writes nothing, and a failure (422) shows the engine's own lines. A load may name a scope of
// the profile, as agenv load --scope does; its plan and its approval both carry it.
import { useEffect, useState } from "preact/hooks"
import { ApiError, apply, read } from "./api.js"
import { Ledger } from "./ledger.jsx"
import { engineSentence, loadPlan, savePlan } from "./plan.js"
import { Sheet } from "./sheet.jsx"

const DIRECTIONS = {
  save: { read: "/api/save/preview", apply: "/api/save/apply", label: "Save to profile", what: "the save preview" },
  load: { read: "/api/load/plan", apply: "/api/load/apply", label: "Load from profile", what: "the load plan" },
}

// A report holds a plan the ledger can draw when it carries the preview or plan object.
const model = (dir, report, doctor) => (dir === "save" ? (report?.preview ? savePlan(report) : null) : report?.plan ? loadPlan(report, doctor) : null)
// With the server gone, the last plan read stays on the screen (dimmed by the page) instead of a failure.
const keep = (old, next) => (next.phase === "failed" && next.error.kind === "offline" && old.report ? { ...old, phase: "done" } : next)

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
  const [dir, setDir] = useState("save")
  const [scope, setScope] = useState(null)
  const [reads, setReads] = useState({ save: { phase: "reading" }, load: { phase: "reading" } })
  const [outcome, setOutcome] = useState(null)

  const pathOf = (d, s) => DIRECTIONS[d].read + (d === "load" && s ? "?scope=" + encodeURIComponent(s) : "")
  const readOne = (d, s = scope) => read(pathOf(d, s)).then((report) => ({ phase: "done", report, at: new Date() }), (error) => ({ phase: "failed", error, at: new Date() }))
  const readAll = async (withStatus) => {
    setReads((r) => ({ save: { ...r.save, phase: "reading" }, load: { ...r.load, phase: "reading" } }))
    if (withStatus) status.reload()
    const [save, load] = await Promise.all([readOne("save"), readOne("load")])
    setReads((r) => ({ save: keep(r.save, save), load: keep(r.load, load) }))
  }
  useEffect(() => { readAll() }, [])
  const scopeTo = async (s) => {
    setScope(s)
    setOutcome(null)
    setReads((r) => ({ ...r, load: { ...r.load, phase: "reading" } }))
    const load = await readOne("load", s)
    setReads((r) => ({ ...r, load: keep(r.load, load) }))
  }

  const choose = (d) => { setDir(d); setOutcome(null) }
  const current = reads[dir]
  const unknown = unknownOf(status, DIRECTIONS[dir].what, current)
  const plan = unknown ? null : model(dir, current.report, doctor)

  const approve = async () => {
    const shown = plan.digest
    try {
      const result = await apply(DIRECTIONS[dir].apply, dir === "load" && scope ? { digest: shown, scope } : { digest: shown })
      setOutcome({ kind: "receipt", dir, result, digest: shown })
      await readAll(true)
    } catch (e) {
      if (e instanceof ApiError && e.kind === "stale" && e.body) {
        setReads((r) => ({ ...r, [dir]: { phase: "done", report: e.body, at: new Date() } }))
        setOutcome({ kind: "stale", dir, digest: shown, at: new Date() })
      } else setOutcome({ kind: "failed", dir, error: e, result: e.body, digest: shown })
    }
  }

  return (
    <div class="work">
      <Ledger
        session={session}
        doctor={doctor}
        directions={Object.entries(DIRECTIONS).map(([id, d]) => ({ id, label: d.label, count: unknownOf(status, d.what, reads[id]) ? undefined : model(id, reads[id].report, doctor)?.covered }))}
        dir={dir}
        what={DIRECTIONS[dir].what}
        read={current}
        plan={plan}
        unknown={unknown}
        reading={reads.save.phase === "reading" || reads.load.phase === "reading"}
        onChoose={choose}
        scope={dir === "load" ? scope : undefined}
        onScope={scopeTo}
        onReadAgain={() => { setOutcome(null); readAll(true) }}
        stale={outcome?.kind === "stale" && outcome.dir === dir ? outcome : null}
      />
      <Sheet session={session} dir={dir} scope={dir === "load" ? scope : null} read={current} plan={plan} outcome={outcome?.dir === dir ? outcome : null} stopped={stopped} onApprove={approve} />
    </div>
  )
}
