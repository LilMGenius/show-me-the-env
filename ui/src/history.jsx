// Time as the profile and this machine keep it: the profile repository's commit tags, which its push
// workflow makes with agenv tags sync (agenv tags list, with create at HEAD and prune through their
// preview and digest), and the runs the journal recorded here, newest first.
import { useState } from "preact/hooks"
import { ApiError, apply, read } from "./api.js"
import { CliLine, Confirm, Fold, Outcome, Reading, stamp, Unread, useRead } from "./ui.jsx"
import { plural } from "./vocab.js"

const where = (t) => (t.remote === null ? "here" : t.local && t.remote ? "here and on origin" : t.local ? "here only" : "on origin only")

// What agenv tags sync would do from this checkout, as tags list plans it, or the engine's sentence for why
// that is not known.
function NextSync({ sync, blocked }) {
  if (!sync) return blocked ? <div class="sub-block"><p class="dim">{blocked[0].toUpperCase() + blocked.slice(1)}.</p></div> : null
  const lines = [
    ...(sync.create.length ? ["The next sync tags " + sync.create.map((c) => c.name + " on " + c.commit.slice(0, 12)).join(", ") + "."] : []),
    ...(sync.rename.length ? ["The next sync renames " + sync.rename.map((r) => r.from + " to " + r.to).join(", ") + "."] : []),
    ...(sync.delete.length ? ["The next sync deletes " + sync.delete.map((d) => d.name).join(", ") + "."] : []),
  ]
  return <div class="sub-block"><ul class="plain dim">{(lines.length ? lines : ["The next sync changes no tag."]).map((l) => <li key={l}>{l}</li>)}</ul></div>
}

// One tag change as agenv tags create or prune previews it: its lines, then one approval of its digest.
// A preview that changed since it was shown comes back in its place, and nothing changes.
function TagChange({ kind, label, onDone }) {
  const [plan, setPlan] = useState(null)
  const [result, setResult] = useState(null)
  const preview = () => { setResult(null); read("/api/tags/" + kind + "/plan").then(setPlan, setResult) }
  const run = () => apply("/api/tags/" + kind + "/apply", { digest: plan.preview.digest }).then(
    (r) => { setPlan(null); setResult(r); onDone() },
    (e) => { if (e instanceof ApiError && e.kind === "stale" && e.body) setPlan(e.body); setResult(e) },
  )
  const digest = plan?.preview?.digest
  return (
    <div class="sub-block">
      <button type="button" onClick={preview}>{label}</button>
      {plan && (
        <>
          <pre class="lines">{(plan.lines ?? []).join("\n")}</pre>
          {plan.status === "needs-consent" && digest && <Confirm action={(kind === "create" ? "Approve the tag " : "Approve pruning ") + digest.slice(0, 8)} question={(kind === "create" ? "Create this tag" : "Delete these tags here and on origin; a deleted tag is gone") + ", digest " + digest.slice(0, 8) + "?"} confirm={kind === "create" ? "Create the tag" : "Delete the tags"} run={run} destructive={kind === "prune"} />}
        </>
      )}
      <Outcome result={result} />
    </div>
  )
}

function Tags({ data, onChanged }) {
  if (data.status !== "satisfied") return <Unread what="The profile tags" body={data} />
  const mark = (name) => (data.retention.prune.includes(name) ? "deleted by prune and the next sync" : data.retention.nextSync?.includes(name) ? "deleted by the next sync" : null)
  const tags = [...data.tags].reverse()
  return (
    <>
      <p class="dim">Keeps the newest {data.keep}{data.timeZoneFrom === "profile" ? ", named in " + data.timeZone : ""}{data.origin ? ", origin " + data.origin : ", no origin remote"}.</p>
      {tags.length === 0 && <p>No profile tags yet. The profile repository's tag workflow tags each pushed commit (agenv tags sync).</p>}
      {tags.length > 0 && (
        <ol class="rail">{tags.map((t) => (
          <li key={t.name} class={mark(t.name) ? "prune" : undefined}>
            <span class="tag mono">{t.name}</span>
            <small>{(t.commit ? t.commit.slice(0, 12) : "commit not fetched") + ", " + where(t)}{mark(t.name) ? ", " + mark(t.name) : ""}</small>
          </li>
        ))}</ol>
      )}
      {data.others.length > 0 && <p class="dim">{plural(data.others.length, "other tag is", "other tags are")} never touched: {data.others.join(", ")}.</p>}
      <NextSync sync={data.sync} blocked={data.syncBlocked} />
      <TagChange kind="create" label="Preview a tag for the profile's HEAD" onDone={onChanged} />
      <TagChange kind="prune" label="Preview pruning old tags" onDone={onChanged} />
      <p class="dim">To tag another commit, run it in a terminal; it prints the same preview and digest:</p>
      <CliLine line={"agenv tags create --data-root " + data.dataRoot + " --commit <commit>"} name="agenv tags create --commit" />
    </>
  )
}

const when = (iso) => { const t = new Date(iso); return isNaN(t) ? iso : stamp(t) }

function Runs({ data }) {
  if (!data.runs.length) return <p>agenv has not changed anything on this machine yet.</p>
  return (
    <table class="list-table">
      <thead><tr><th scope="col">Run</th><th scope="col">Started</th><th scope="col">Written</th><th scope="col">Finished</th><th scope="col">Rolled back</th></tr></thead>
      <tbody>{data.runs.map((r) => (
        <tr key={r.runId}><th scope="row" class="mono">{r.runId}</th><td data-label="Started">{when(r.startedAt)}</td><td data-label="Written">{r.writes}</td><td data-label="Finished">{r.completed}</td><td data-label="Rolled back">{r.rolledBack}{r.conflicts ? " (" + r.conflicts + " kept)" : ""}</td></tr>
      ))}</tbody>
    </table>
  )
}

export function History() {
  const tags = useRead("/api/tags", { now: false })
  const runs = useRead("/api/journal", { now: false })
  return (
    <Fold id="history" title="Profile tags and runs" summary="agenv tags, and the journal of this machine" onOpen={() => { tags.reload(); runs.reload() }}>
      <h3>Profile tags</h3>
      <Reading what="the profile tags" state={tags}>{(d) => <Tags data={d} onChanged={tags.reload} />}</Reading>
      <h3>Runs on this machine</h3>
      <Reading what="the journal" state={runs}>{(d) => <Runs data={d} />}</Reading>
    </Fold>
  )
}
