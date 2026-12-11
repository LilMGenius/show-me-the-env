// Creator profiles from the catalog: adopt one through its plan and digest, then follow it, as agenv
// catalog, adopt and follow do. A change without a digest (the follow policy, stopping) runs only when
// pressed and names itself on its key.
import { useState } from "preact/hooks"
import { apply } from "./api.js"
import { Confirm, Fold, Outcome, Reading, Unread, useRead } from "./ui.jsx"
import { FOLLOW, plural, POLICY } from "./vocab.js"

function statusOf(e) {
  if (!e.adoption) return "Not adopted"
  if (!e.adoption.following) return FOLLOW.stopped
  return FOLLOW[e.follow?.status] ?? e.follow?.status ?? FOLLOW.current
}

function PlanLines({ plan, permissions, preserved }) {
  return (
    <>
      {plan.actions.length ? <ul class="plain">{plan.actions.map((a, i) => <li key={i}>{a}</li>)}</ul> : <p>No change on this machine; adopting records the revision you approve.</p>}
      <p>Asks for: {permissions?.length ? permissions.join(", ") : "nothing"}</p>
      {preserved?.length > 0 && <p>Kept as yours: <span class="mono">{preserved.map((x) => x.resourceKey).join(", ")}</span></p>}
    </>
  )
}

// One approval through a plan: the digest goes back as it was shown, a stale one shows the new plan.
function Approve({ id, plan, path, verb, onDone }) {
  const [result, setResult] = useState(null)
  const run = () => apply(path, { profile: id, digest: plan.digest }).then((r) => { setResult(r); onDone() }, (e) => setResult(e))
  return (
    <>
      <Confirm action={verb + " " + id + " " + plan.digest.slice(0, 8)} question={verb + " " + id + " with digest " + plan.digest.slice(0, 8) + "?"} confirm={verb + " " + id} run={run} />
      <Outcome result={result} />
    </>
  )
}

function Adopt({ id, onDone }) {
  const p = useRead("/api/adopt/plan?profile=" + id)
  return (
    <div class="sub-block">
      <Reading what={"the plan to adopt " + id} state={p}>{(d) => d.plan ? (
        <>
          <PlanLines plan={d.plan} permissions={d.permissions} preserved={d.preserved} />
          {d.status === "needs-consent" && <Approve id={id} plan={d.plan} path="/api/adopt/apply" verb="Adopt" onDone={onDone} />}
        </>
      ) : <Unread what={"The plan to adopt " + id} body={d} />}</Reading>
    </div>
  )
}

function Update({ id, check, onDone }) {
  const f = check.follow
  if (!f || f.status !== "update-available") return <Outcome result={check} />
  const d = f.diff
  return (
    <div class="sub-block">
      <p>{f.reason}</p>
      <ul class="plain">
        {d.tools.added.map((t) => <li key={"a" + t}>adds <span class="mono">{t}</span></li>)}
        {d.tools.removed.map((t) => <li key={"r" + t}>drops <span class="mono">{t}</span></li>)}
        {d.tools.changed.map((t) => <li key={"c" + t.id}><span class="mono">{t.id}</span> {t.from} → {t.to}</li>)}
        {d.permissions.added.map((x) => <li key={"p" + x}>asks for <strong>{x}</strong></li>)}
      </ul>
      {check.status === "needs-consent" && check.plan && <Approve id={id} plan={check.plan} path="/api/follow/apply" verb="Update" onDone={onDone} />}
    </div>
  )
}

function Follow({ e, onChanged }) {
  const [check, setCheck] = useState(null)
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const post = (path, body, keep) => {
    setBusy(true)
    return apply(path, body).then((r) => { if (keep) setCheck(r); else { setResult(null); onChanged() } }, setResult).finally(() => setBusy(false))
  }
  const policy = e.adoption.policy
  return (
    <>
      <div class="seg" role="group" aria-label={"Follow policy of " + e.id}>
        {Object.entries(POLICY).map(([value, label]) => (
          <button key={value} type="button" aria-pressed={value === policy ? "true" : "false"} disabled={busy} onClick={() => value !== policy && post("/api/follow/settings", { profile: e.id, policy: value })}>{label}</button>
        ))}
      </div>
      <div class="row-actions">
        <button type="button" disabled={busy} onClick={() => post("/api/follow/check", { profile: e.id }, true)}>Check {e.id} for an update</button>
        <Confirm action={"Stop following " + e.id} question={"Stop following " + e.id + "? No later revision is applied; what it installed stays."} confirm="Stop following" run={() => post("/api/follow/settings", { profile: e.id, stop: true })} destructive />
      </div>
      <p class="dim">Under {POLICY["compatible-auto"].toLowerCase()}, a check applies an update that asks for nothing new without showing it first.</p>
      <Outcome result={result} />
      {check && <Update id={e.id} check={check} onDone={() => { setCheck(null); onChanged() }} />}
    </>
  )
}

function Entry({ e, onChanged }) {
  const [open, setOpen] = useState(false)
  return (
    <li class="entry" aria-labelledby={"p-" + e.id}>
      <div class="entry-head"><h3 id={"p-" + e.id} class="mono">{e.id}</h3><span class="badge state">{statusOf(e)}</span></div>
      <p>{e.intendedWorkflow}</p>
      <p class="dim">by {e.creator}, {e.license}, {e.platforms.join(", ")}{e.runsHere ? "" : " (not this machine)"}; asks for {e.permissions.length ? e.permissions.join(", ") : "nothing"}; {plural(e.tools.length, "tool", "tools")}{e.tools.length ? ": " + e.tools.map((t) => t.id + " " + t.version).join(", ") : ""}</p>
      {!e.adoption && e.runsHere && <button type="button" class="toggle" aria-expanded={open ? "true" : "false"} onClick={() => setOpen(!open)}>Review adopting {e.id}</button>}
      {!e.adoption && open && <Adopt id={e.id} onDone={onChanged} />}
      {e.adoption?.following && <Follow e={e} onChanged={onChanged} />}
    </li>
  )
}

export function Following() {
  const c = useRead("/api/catalog", { now: false })
  return (
    <Fold id="following" title="Following profiles" summary="agenv catalog, adopt and follow" onOpen={c.reload}>
      <button type="button" class="quiet" onClick={c.reload} disabled={c.phase === "reading"}>Read the catalog again</button>
      <Reading what="the catalog" state={c}>{(d) => d.status !== "satisfied" ? <Unread what="The catalog" body={d} /> : d.entries.length === 0 ? <p>The catalog is empty.</p> : (
        <ul class="entries">{d.entries.map((e) => <Entry key={e.id} e={e} onChanged={c.reload} />)}</ul>
      )}</Reading>
    </Fold>
  )
}
