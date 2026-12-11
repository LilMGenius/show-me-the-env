// Upkeep: the programs agenv relies on that this machine lacks (agenv init), the drafts agenv
// contribute wrote, and the hook repair and ignored notes, which run from the CLI.
import { useState } from "preact/hooks"
import { apply } from "./api.js"
import { CliLine, Confirm, Fold, Outcome, Reading, Unread, useRead } from "./ui.jsx"
import { DRAFT } from "./vocab.js"

function Missing({ data }) {
  if (data.status === "unavailable") return <Unread what="The programs agenv relies on" body={data} />
  const list = data.recommendations ?? []
  if (!list.length) return <p>agenv init finds nothing missing on this machine.</p>
  return <ul class="plain">{list.map((x) => <li key={x.id}><span class="mono">{x.id}</span>: {x.reason}</li>)}</ul>
}

function Draft({ item, onChanged }) {
  const [result, setResult] = useState(null)
  const d = item.draft
  const send = () => apply("/api/contribute/send", { id: item.id, digest: d.preview }).then((r) => { setResult(r); onChanged() }, setResult)
  const withdraw = () => apply("/api/contribute/withdraw", { id: item.id }).then(() => onChanged(), setResult)
  return (
    <li class="entry">
      <div class="entry-head"><h4>{d.title}</h4><span class="badge state">{DRAFT[item.state] ?? item.state}</span></div>
      <p class="dim">{d.kind === "pull-request" ? "Draft pull request" : "Issue"} to <span class="mono">{d.target}</span>{item.ref ? ", sent as " + item.ref : ""}</p>
      <pre class="lines" aria-label={"Text of " + d.title}>{d.body}</pre>
      {item.state === "pending" && (
        <div class="row-actions">
          {d.kind === "issue"
            ? <Confirm action={"Send " + d.preview.slice(0, 8)} question={"Send this issue to " + d.target + " through your gh sign-in?"} confirm="Send the issue" run={send} />
            : <CliLine line={"agenv contribute --send " + item.id + " --approve " + d.preview + " --head <branch>"} name={"the send of " + item.id} />}
          <Confirm action={"Withdraw " + d.title} question={"Withdraw " + d.title + "? A withdrawn draft is never sent, and agenv contribute never drafts it again."} confirm="Withdraw the draft" run={withdraw} destructive />
        </div>
      )}
      <Outcome result={result} />
    </li>
  )
}

export function Upkeep() {
  const missing = useRead("/api/recommendations", { now: false })
  const drafts = useRead("/api/contributions", { now: false })
  return (
    <Fold id="upkeep" title="Upkeep" summary="missing programs, drafts, hooks and ignored notes" onOpen={() => { missing.reload(); drafts.reload() }}>
      <h3>Programs agenv relies on</h3>
      <Reading what="what this machine lacks" state={missing}>{(d) => <Missing data={d} />}</Reading>
      <h3>Contribution drafts</h3>
      <Reading what="the drafts" state={drafts}>{(d) => d.drafts.length === 0 ? <p>No drafts. agenv contribute writes one from a finding.</p> : <ul class="entries">{d.drafts.map((x) => <Draft key={x.id} item={x} onChanged={drafts.reload} />)}</ul>}</Reading>
      <h3>Windows plugin hooks</h3>
      <p>Status reports the hooks and changes nothing; patch repairs the ones that are not healthy and proves the result.</p>
      <CliLine line="agenv hooks status" name="agenv hooks status" />
      <CliLine line="agenv hooks patch" name="agenv hooks patch" />
      <h3>Ignored notes</h3>
      <p>Keeps the ignored ledgers, evidence and notes of your repositories in the private profile, and puts them back on another machine.</p>
      <CliLine line="agenv ignored --root <folder holding repositories>" name="agenv ignored" />
      <CliLine line="agenv ignored --restore --root <folder>" name="agenv ignored --restore" />
    </Fold>
  )
}
