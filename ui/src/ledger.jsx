// The difference ledger: one row per line the chosen plan covers, grouped by kind with counts, and
// the lines it leaves out with the engine's reason. Nothing is folded away, and the plan's approval
// comes after the last line, so every line the digest covers is passed before it can be approved.
import { groups, engineSentence } from "./plan.js"
import { clock, useArrival, useElapsed } from "./ui.jsx"
import { count, groupTitle, KIND_ORDER, plural, restartSentence, signingWord } from "./vocab.js"

function Direction({ directions, dir, onChoose, locked }) {
  return (
    <div class="seg" role="group" aria-label="Direction">
      {directions.map((d) => (
        <button key={d.id} type="button" aria-pressed={d.id === dir ? "true" : "false"} disabled={locked} onClick={() => onChoose(d.id)}>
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

// One line from doctor under the title: signing, saves waiting for approval, problems found; while
// doctor still reads this machine, that it does.
function machineLine(doctor, checking) {
  if (!doctor) return checking ? "reading this machine" : null
  if (doctor.status === "unavailable") return "doctor could not run: " + (doctor.error ?? "")
  const parts = [signingWord(doctor.signing), doctor.pending?.length ? plural(doctor.pending.length, "save waits for approval", "saves wait for approval") : "no saves waiting", doctor.problems?.length ? plural(doctor.problems.length, "problem", "problems") + " (This machine, below)" : null]
  return parts.filter(Boolean).join(", ")
}

const summary = (plan) => groups(plan.rows, KIND_ORDER).map(([kind, rows]) => count(rows.length, kind)).join(", ")

function StaleNote({ stale, digest }) {
  const ref = useArrival()
  return <p class="note" role="status" tabIndex={-1} ref={ref}>The plan changed after {clock(stale.at)}: nothing was written. This is the plan as it reads now, digest <span class="mono">{digest.slice(0, 8)}</span>.</p>
}

function Body({ what, read, plan, unknown, stale, dir }) {
  if (!read.report && read.phase === "reading") return <p class="reading-hold" role="status">Reading {what} and this machine. The ledger appears when the read finishes.</p>
  const why = unknown ?? (plan ? null : what + " could not be read: " + (engineSentence(read.report) ?? "the engine sent no plan"))
  if (why) return <p class="note" role="alert">{why[0].toUpperCase() + why.slice(1).replace(/\.$/, "")}. Nothing is counted as matching; Read again tries once more.</p>
  const matches = plan.status === "satisfied"
  const idle = plan.idle && !matches
  const restart = plan.restart?.length ? restartSentence(plan.restart) : null
  return (
    <>
      {stale && <StaleNote stale={stale} digest={plan.digest} />}
      {matches && <p class="matches" role="status">{dir === "save" ? "Nothing to save: the profile matches this machine." : "Nothing to load: this machine matches the profile."} Read {clock(read.at)}.</p>}
      {idle && <p class="note" role="status">{plan.status === "needs-restart" ? "Nothing to load." : "Nothing to load, but this machine is not known to match the profile."} Read {clock(read.at)}. {restart}</p>}
      {!idle && restart && <p class="note">{restart}</p>}
      {!matches && plan.rows.length > 0 && <p class="sub">{summary(plan)} to {dir === "save" ? "write into the profile" : "apply on this machine"}.</p>}
      {(plan.rows.length > 0 || plan.outside.length > 0) && <Rows plan={plan} />}
    </>
  )
}

export function Ledger({ session, doctor, checking, directions, dir, what, read, plan, unknown, reading, locked, onChoose, scope, scopes, onScope, onReadAgain, stale, approval }) {
  const title = (session ? session.machine : "This machine") + " against the profile"
  const waited = useElapsed(reading)
  return (
    <section class="ledger" id="ledger" aria-labelledby="ledger-title" aria-busy={reading ? "true" : undefined}>
      <h1 id="ledger-title" tabIndex={-1}><span class="path">{title}</span></h1>
      <p class="sub read-line">{read.at ? "Read " + clock(read.at) : "Reading"}{machineLine(doctor, checking) ? ", " + machineLine(doctor, checking) : ""}</p>
      <div class="controls">
        <Direction directions={directions} dir={dir} onChoose={onChoose} locked={locked} />
        <button type="button" class="quiet" onClick={onReadAgain} disabled={locked}>Read again</button>
      </div>
      {waited >= 30 && <p class="sub" role="status">Still reading after {waited} s. The engine may be waiting on a program it started; Read again starts the read over.</p>}
      {scope !== undefined && <Scope scope={scope} scopes={scopes} onScope={onScope} locked={locked} />}
      {scope && <p class="sub">Limited to scope <span class="mono">{scope}</span>: only what scopes/{scope}.json names.</p>}
      <div class={reading && read.report ? "fade dimmed" : "fade"} key={dir}>
        <Body what={what} read={read} plan={plan} unknown={unknown} stale={stale} dir={dir} />
        {approval}
      </div>
    </section>
  )
}
// A load limited to one scope of the profile, as agenv load --scope <name> takes one name: each
// scopes/*.json the engine found, checked as a load checks it, or the whole profile, one at a time.
// A scope that fails its check shows the engine's sentence and cannot be chosen. A profile the engine
// cannot read offers no scope; the ledger says why, as the load plan fails for the same reason.
function Scope({ scope, scopes, onScope, locked }) {
  const answer = scopes.data
  if (answer?.status === "unavailable") return null
  const unread = scopes.phase === "failed" ? scopes.error.message : null
  const listed = answer?.scopes ?? []
  if (!unread && answer && listed.length === 0) return <p class="sub">This profile has no scopes in scopes/, so a load covers the whole profile.</p>
  return (
    <fieldset class="scope" disabled={locked}>
      <legend>Scope</legend>
      <div class="pick"><input id="scope-whole" type="radio" name="scope" value="" checked={!scope} onChange={() => onScope(null)} /><label for="scope-whole">Whole profile</label></div>
      {listed.map((s, i) => (
        <div key={s.name} class={s.error ? "pick refused" : "pick"}>
          <input id={"scope-" + i} type="radio" name="scope" value={s.name} checked={scope === s.name} disabled={Boolean(s.error)} aria-describedby={s.error ? "scope-why-" + i : undefined} onChange={() => onScope(s.name)} />
          <label for={"scope-" + i} class="mono">{s.name}</label>
          {s.error && <span class="why" id={"scope-why-" + i}>{s.error}</span>}
        </div>
      ))}
      {scopes.phase === "reading" && !answer && <p class="dim" role="status">Reading the profile's scopes.</p>}
      {unread && <p class="note" role="alert">The profile's scopes could not be read: {unread}</p>}
    </fieldset>
  )
}

