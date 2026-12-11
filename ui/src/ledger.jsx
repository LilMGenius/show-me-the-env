// The difference ledger: one row per line the chosen plan covers, grouped by kind with counts, and
// the lines it leaves out with the engine's reason. Nothing is folded away: every line the digest
// covers is on the screen before the sheet beside it can approve it.
import { groups, engineSentence } from "./plan.js"
import { clock } from "./ui.jsx"
import { count, groupTitle, KIND_ORDER, plural, signingWord } from "./vocab.js"

function Direction({ directions, dir, onChoose }) {
  return (
    <div class="seg" role="group" aria-label="Direction">
      {directions.map((d) => (
        <button key={d.id} type="button" aria-pressed={d.id === dir ? "true" : "false"} onClick={() => onChoose(d.id)}>
          {d.label}{d.count !== undefined && <span class="n">{d.count}</span>}
        </button>
      ))}
    </div>
  )
}

function Row({ row, outside }) {
  return (
    <tr class={outside ? "out" : undefined}>
      <td class="res">{row.resource}</td>
      <td class="pl">
        {outside ? <span class="badge">{row.why}</span> : <b>{row.change}</b>}
        {outside && row.change && <span class="dim"> {row.change}</span>}
        {row.detail && <span class="detail"> {row.detail}</span>}
        {row.note && <span class="note-line"> {row.note}</span>}
        {row.here && <span class="here">here: {row.here}</span>}
      </td>
    </tr>
  )
}

function Rows({ plan }) {
  const drawn = groups(plan.rows, KIND_ORDER)
  return (
    <table class="rows">
      <thead><tr><th scope="col">Resource</th><th scope="col">Plan</th></tr></thead>
      {drawn.map(([kind, rows]) => (
        <tbody key={kind}>
          <tr class="group"><th scope="colgroup" colSpan={2}>{groupTitle(kind)}<span class="n">{rows.length}</span></th></tr>
          {rows.map((r, i) => <Row key={i} row={r} />)}
        </tbody>
      ))}
      {plan.outside.length > 0 && (
        <tbody>
          <tr class="group"><th scope="colgroup" colSpan={2}>Not in this plan<span class="n">{plan.outside.length}</span></th></tr>
          {plan.outside.map((r, i) => <Row key={i} row={r} outside />)}
        </tbody>
      )}
    </table>
  )
}

// One line from doctor under the title: signing, saves waiting for approval, problems found.
function machineLine(doctor) {
  if (!doctor) return null
  if (doctor.status === "unavailable") return "doctor could not run: " + (doctor.error ?? "")
  const parts = [signingWord(doctor.signing), doctor.pending?.length ? plural(doctor.pending.length, "save waits for approval", "saves wait for approval") : "no saves waiting", doctor.problems?.length ? plural(doctor.problems.length, "problem", "problems") + " (This machine, below)" : null]
  return parts.filter(Boolean).join(", ")
}

const summary = (plan) => groups(plan.rows, KIND_ORDER).map(([kind, rows]) => count(rows.length, kind)).join(", ")

function Body({ what, read, plan, unknown, stale, dir }) {
  if (!read.report && read.phase === "reading") return <p class="dim" role="status">Reading {what} and this machine. The ledger appears when the read finishes.</p>
  const why = unknown ?? (plan ? null : what + " could not be read: " + (engineSentence(read.report) ?? "the engine sent no plan"))
  if (why) return <p class="note" role="alert">{why[0].toUpperCase() + why.slice(1).replace(/\.$/, "")}. Nothing is counted as matching; Read again tries once more.</p>
  const matches = plan.status === "satisfied"
  return (
    <>
      {stale && <p class="note" role="status">The plan changed after {clock(stale.at)}: nothing was written. This is the plan as it reads now, digest <span class="mono">{plan.digest.slice(0, 8)}</span>.</p>}
      {matches && <p class="matches" role="status">{dir === "save" ? "Nothing to save: the profile matches this machine." : "Nothing to load: this machine matches the profile."} Read {clock(read.at)}.</p>}
      {!matches && plan.rows.length > 0 && <p class="sub">{summary(plan)} to {dir === "save" ? "write into the profile" : "apply on this machine"}.</p>}
      {(plan.rows.length > 0 || plan.outside.length > 0) && <Rows plan={plan} />}
    </>
  )
}

export function Ledger({ session, doctor, directions, dir, what, read, plan, unknown, reading, onChoose, scope, onScope, onReadAgain, stale }) {
  const title = (session ? session.machine : "This machine") + " against the profile"
  return (
    <section class="ledger" id="ledger" aria-labelledby="ledger-title" aria-busy={reading ? "true" : undefined}>
      <h1 id="ledger-title" tabIndex={-1}><span class="path">{title}</span></h1>
      <p class="sub">{read.at ? "Read " + clock(read.at) : "Reading"}{machineLine(doctor) ? ", " + machineLine(doctor) : ""}</p>
      <div class="controls">
        <Direction directions={directions} dir={dir} onChoose={onChoose} />
        <button type="button" class="quiet" onClick={onReadAgain} disabled={reading}>Read again</button>
      </div>
      {scope !== undefined && <Scope scope={scope} onScope={onScope} />}
      {scope && <p class="sub">Limited to scope <span class="mono">{scope}</span>: only what scopes/{scope}.json names.</p>}
      <div class={reading ? "fade dimmed" : "fade"} key={dir}>
        <Body what={what} read={read} plan={plan} unknown={unknown} stale={stale} dir={dir} />
      </div>
    </section>
  )
}
// A load limited to one scope of the profile: the name is the CLI's --scope value, checked by the
// engine; Whole profile reads the plan without it.
function Scope({ scope, onScope }) {
  const submit = (e) => { e.preventDefault(); const name = new FormData(e.currentTarget).get("scope").trim(); if (name) onScope(name) }
  return (
    <form class="scope" onSubmit={submit}>
      <label>Scope <input name="scope" type="text" autocomplete="off" spellcheck={false} placeholder="name in scopes/" defaultValue={scope ?? ""} /></label>
      <button type="submit">Read the scope's plan</button>
      {scope && <button type="button" onClick={() => onScope(null)}>Whole profile</button>}
    </form>
  )
}

