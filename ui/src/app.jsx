// The page: a read-only header of the facts agenv ui started with, the first screen (ledger and plan
// sheet), and the sections that open with one click. The server stopping or the session ending holds
// for every request after it, so either one is shown once for the whole page.
import { useEffect, useState } from "preact/hooks"
import { onConnection } from "./api.js"
import { Following } from "./following.jsx"
import { Machines, ThisMachine } from "./machine.jsx"
import { History } from "./history.jsx"
import { clock, useRead } from "./ui.jsx"
import { Upkeep } from "./upkeep.jsx"
import { Workspace } from "./workspace.jsx"

export function NoSession() {
  return (
    <main class="lone">
      <h1>agenv</h1>
      <p>This window has no session. Run <code>agenv ui</code> to open a new one.</p>
    </main>
  )
}

function Header({ status }) {
  const s = status.data?.session
  if (!s) return (
    <header class="bar">
      <span class="wordmark">agenv</span>
      <span>{status.phase === "failed" ? "The session facts could not be read: " + status.error.message : "Reading the session facts."}</span>
    </header>
  )
  return (
    <header class="bar">
      <span class="wordmark">agenv <span class="dim">{s.version}</span></span>
      <dl class="facts" aria-label="Session">
        <div><dt>Machine</dt><dd><span class="shape" aria-hidden="true" />{s.machine} <span class="dim">(this one)</span></dd></div>
        <div><dt>Profile</dt><dd><span class="path mono">{s.dataRoot ?? "none chosen"}</span> <span class="dim">{s.isSnapshot ? "snapshot repository" : s.dataRoot ? "" : "save writes into the snapshot repository " + s.snapshotRoot}</span></dd></div>
        <div><dt>State</dt><dd><span class="path mono">{s.stateRoot}</span></dd></div>
        <div><dt>Secrets</dt><dd>{s.includeSecrets ? "included in save and load" : "not included"}</dd></div>
      </dl>
    </header>
  )
}

function reopen(s) {
  return "agenv ui" + (s?.dataRoot ? " --data-root " + (/\s/.test(s.dataRoot) ? '"' + s.dataRoot + '"' : s.dataRoot) : "") + (s?.includeSecrets ? " --include-secrets" : "")
}

export function App() {
  const status = useRead("/api/status")
  const [lost, setLost] = useState(null)
  useEffect(() => onConnection((kind) => setLost((l) => l ?? { kind, at: new Date() })), [])
  const machine = status.data?.session?.machine
  useEffect(() => { if (machine) document.title = machine + " against the profile · agenv" }, [machine])
  if (lost?.kind === "ended") return <main class="lone"><h1>agenv</h1><p role="alert">This window's session has ended. Run <code>agenv ui</code> to open a new one.</p></main>
  const session = status.data?.session ?? null
  return (
    <div class={lost ? "shell stopped" : "shell"}>
      <a class="skip" href="#ledger-title">Skip to the ledger</a>
      <Header status={status} />
      {lost && <p class="banner" role="alert">agenv ui stopped at {clock(lost.at)}. What was read before stays below and can no longer be approved. Start it again: <code>{reopen(session)}</code></p>}
      <main id="main" inert={lost ? true : undefined}>
        <Workspace session={session} status={status} stopped={Boolean(lost)} />
        <div class="more">
          <ThisMachine status={status} />
          <History />
          <Following />
          <Upkeep />
          <Machines />
        </div>
      </main>
    </div>
  )
}
