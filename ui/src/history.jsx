// Time as the profile and this machine keep it: the profile repository's save tags (agenv tags list)
// and the runs the journal recorded here, newest first.
import { CliLine, Fold, Reading, stamp, Unread, useRead } from "./ui.jsx"
import { plural } from "./vocab.js"

const where = (t) => (t.remote === null ? "here" : t.local && t.remote ? "here and on origin" : t.local ? "here only" : "on origin only")

function Tags({ data }) {
  if (data.status !== "satisfied") return <Unread what="The profile tags" body={data} />
  const mark = (name) => (data.retention.prune.includes(name) ? "deleted by prune and the next save" : data.retention.nextSave.includes(name) ? "deleted by the next save" : null)
  const tags = [...data.tags].reverse()
  return (
    <>
      <p class="dim">Keeps the newest {data.keep}, named in {data.timeZone}{data.origin ? ", origin " + data.origin : ", no origin remote"}.</p>
      {tags.length === 0 && <p>No save tags yet. A save into the snapshot repository makes the first.</p>}
      {tags.length > 0 && (
        <ol class="rail">{tags.map((t) => (
          <li key={t.name} class={mark(t.name) ? "prune" : undefined}>
            <span class="tag mono">{t.name}</span>
            <small>{(t.commit ? t.commit.slice(0, 12) : "commit not fetched") + ", " + where(t)}{mark(t.name) ? ", " + mark(t.name) : ""}</small>
          </li>
        ))}</ol>
      )}
      {data.others.length > 0 && <p class="dim">{plural(data.others.length, "other tag is", "other tags are")} never touched: {data.others.join(", ")}.</p>}
      <p class="dim">Tagging a chosen commit and pruning old tags each print a preview and its digest in a terminal:</p>
      <CliLine line={"agenv tags create --data-root " + data.dataRoot + " --commit <commit>"} name="agenv tags create" />
      <CliLine line={"agenv tags prune --data-root " + data.dataRoot} name="agenv tags prune" />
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
        <tr key={r.runId}><th scope="row" class="mono">{r.runId}</th><td>{when(r.startedAt)}</td><td>{r.writes}</td><td>{r.completed}</td><td>{r.rolledBack}{r.conflicts ? " (" + r.conflicts + " kept)" : ""}</td></tr>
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
      <Reading what="the profile tags" state={tags}>{(d) => <Tags data={d} />}</Reading>
      <h3>Runs on this machine</h3>
      <Reading what="the journal" state={runs}>{(d) => <Runs data={d} />}</Reading>
    </Fold>
  )
}
