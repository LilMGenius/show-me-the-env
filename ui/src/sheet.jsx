// The plan sheet: what the digest covers, counted, its details and the engine's answer once the plan
// ran. The seal color marks only the digest a person approves. The approval itself follows the
// ledger's last line (Approval, below). A plan with a line this screen cannot draw offers no approval,
// only the plan as the CLI prints it.
import { commandLine } from "./plan.js"
import { CliLine, clock, Confirm, Fold, useArrival } from "./ui.jsx"
import { plural, restartSentence, stateWord } from "./vocab.js"

const VERB = { save: ["Save", "change", "changes"], load: ["Load", "step", "steps"] }
const groupsOf = (digest) => digest.match(/.{1,8}/g) ?? []

function Seal({ state, digest }) {
  const mark = { preview: "····", failed: "×", receipt: digest.slice(0, 4) }[state]
  return <span class={"seal is-" + state} aria-hidden="true">{mark}</span>
}

function Digest({ plan, label }) {
  return (
    <div class="seal-row">
      <Seal state="preview" digest={plan.digest} />
      <p class="digest"><span class="k">{label}</span><br /><b>{plan.digest.slice(0, 8)}</b></p>
    </div>
  )
}

// What happens once the digest is approved, from what the engine reported about this plan.
function after(dir, plan, session) {
  if (dir === "load") return ["apply " + plural(plan.covered - plan.blocked, "step", "steps") + " on this machine; the journal in " + session.stateRoot + " records the run and keeps copies of the files it replaces"]
  if (plan.snapshot) return ["write the files into " + plan.snapshot.dataRoot, "commit and push to " + plan.snapshot.repository + " (" + plan.snapshot.visibility + ")"]
  return ["write the files into " + session.dataRoot + "; nothing is committed or pushed"]
}

function Details({ dir, plan, session }) {
  return (
    <Fold id="plan-details" title="Plan details" inner>
        <h3>Digest</h3>
        <p class="digest-full mono">{groupsOf(plan.digest).map((g, i) => <span key={i} class={i === 0 && plan.approvable ? "first" : undefined}>{g}</span>)}</p>
        {plan.next && <><h3>Same plan in a terminal</h3><CliLine line={commandLine(plan.next)} name={"the agenv " + dir + " approval"} /></>}
        {plan.approvable && <><h3>After approval</h3><ul class="plain">{after(dir, plan, session).map((l) => <li key={l}>{l}</li>)}</ul></>}
        <h3>What the CLI prints</h3>
        <pre class="lines">{plan.lines.join("\n")}</pre>
        <h3>The engine's answer</h3>
        <pre class="lines">{JSON.stringify(plan.report, null, 2)}</pre>
    </Fold>
  )
}

function Receipt({ dir, outcome }) {
  const ref = useArrival()
  const r = outcome.result
  const step = (x) => (x.status === "changed" ? "" : stateWord(x.status) + ": ") + (x.summary ?? x.operation)
  const lines = dir === "save" ? [...(r.written ?? []).map((w) => "wrote " + w), ...(r.pushed ? ["commit " + r.pushed.commit.slice(0, 12) + ", pushed"] : [])] : (r.results ?? []).map(step)
  return (
    <div class="receipt fade" role="status" tabIndex={-1} ref={ref}>
      <div class="seal-row"><Seal state="receipt" digest={outcome.digest} /><p><strong>{dir === "save" ? "Saved" : "Loaded"}</strong> <span class="mono">{outcome.digest.slice(0, 8)}</span></p></div>
      <ul class="plain">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
      {r.check?.restart?.length > 0 && <p>{restartSentence(r.check.restart)}</p>}
      {r.runId && <p class="dim">Run <span class="mono nowrap">{r.runId}</span>. Copies of the files it replaced are under rollback in the state folder.</p>}
    </div>
  )
}

function Failure({ dir, outcome }) {
  const ref = useArrival()
  const r = outcome.result
  const written = (r?.results ?? []).filter((x) => x.status === "changed").length
  return (
    <div class="failure fade" role="alert" tabIndex={-1} ref={ref}>
      <div class="seal-row"><Seal state="failed" digest={outcome.digest} /><p><strong>{dir === "save" ? "The save failed" : "The load failed"}</strong></p></div>
      <p>{outcome.error.message}</p>
      {r?.results && <p class="dim">{plural(written, "step was", "steps were")} written before it stopped{r.runId ? "; run " + r.runId + " keeps copies of what they replaced" : ""}.</p>}
      <p class="dim">The plan was read again after the failure; its approval is at the end of the ledger, for once the cause is fixed.</p>
    </div>
  )
}

// The one approval of a plan, drawn after the ledger's last line so a person passes every line before
// reaching it; a plan the screen cannot approve draws none. Its confirm step belongs to the plan and
// scope it was opened on, so choosing another scope, or a read that brings another digest, closes it.
export function Approval({ session, dir, scope, read, plan, stopped, onApprove }) {
  if (!plan?.approvable) return null
  const [Verb, one, many] = VERB[dir]
  const runs = plan.covered - plan.blocked
  return (
    <div class="approve">
      <Confirm
        key={plan.digest + ":" + (scope ?? "")}
        action={"Approve " + plan.digest.slice(0, 8)}
        question={Verb + " " + plural(runs, one, many) + (dir === "save" ? " into " + (plan.snapshot?.dataRoot ?? session?.dataRoot) : " onto this machine") + (scope ? ", scope " + scope : "") + "?"}
        confirm={Verb + " " + plural(runs, one, many)}
        note={"Sends digest " + plan.digest.slice(0, 8) + " only. If anything changed since " + clock(read.at) + ", nothing is written and the new plan takes this place."}
        run={onApprove}
        disabled={stopped}
      />
    </div>
  )
}

export function Sheet({ session, dir, scope, read, plan, outcome }) {
  const [Verb, one, many] = VERB[dir]
  const state = outcome?.kind === "receipt" ? outcome.result.status : outcome?.kind === "failed" ? "failed" : plan ? plan.status : read.phase === "reading" ? null : "unavailable"
  const body = () => {
    if (!plan) return <p class="dim">{read.phase === "reading" ? "The approval appears when the read finishes." : "No plan to approve: it could not be read."}</p>
    if (plan.status === "satisfied" || plan.idle) return <p class="dim">Nothing to approve.</p>
    if (plan.undrawn.length) return (
      <div class="cannot">
        <p><strong>Cannot approve here.</strong> This plan holds a kind of change this screen cannot draw, so here it is as agenv {dir} prints it. Its last line is the command that approves it.</p>
        <pre class="lines">{plan.lines.join("\n")}</pre>
      </div>
    )
    if (!plan.approvable) return (
      <div class="cannot">
        <p><strong>This {dir} cannot run.</strong> {plural(plan.outside.length, "line stops", "lines stop")} it, listed in the ledger. agenv {dir} prints:</p>
        <pre class="lines">{plan.lines.join("\n")}</pre>
      </div>
    )
    const runs = plan.covered - plan.blocked
    const covers = plural(plan.covered, one, many) + (plan.blocked ? ": " + runs + " to run, " + plan.blocked + " blocked" : "")
    return (
      <>
        <p>This digest covers {covers}.</p>
        <Digest plan={plan} label="Digest, not approved" />
        <p class="dim">The approval follows the ledger's last line.</p>
      </>
    )
  }
  return (
    <aside class="plan" aria-labelledby="plan-title">
      <div class="entry-head"><h2 id="plan-title">{Verb} plan</h2>{state && <span class="badge state">{stateWord(state)}</span>}</div>
      <p class="sub">agenv {dir}{scope ? " --scope " + scope : ""}, {dir === "save" ? "into" : "from"} <span class="path">{plan?.snapshot?.dataRoot ?? session?.dataRoot ?? session?.snapshotRoot ?? "the profile"}</span></p>
      {outcome?.kind === "receipt" && <Receipt dir={dir} outcome={outcome} />}
      {outcome?.kind === "failed" && <Failure dir={dir} outcome={outcome} />}
      {body()}
      {plan && <Details dir={dir} plan={plan} session={session ?? {}} />}
    </aside>
  )
}
