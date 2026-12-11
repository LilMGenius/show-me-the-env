// The page: a read-only header of the facts agenv ui started with, the first screen (ledger and plan
// sheet), and the sections that open with one click. The server stopping or the session ending holds
// for every request after it, so either one is shown once for the whole page.
import { useEffect, useState } from "preact/hooks"
import { onConnection } from "./api.js"
import { Following } from "./following.jsx"
import { Machines, ThisMachine } from "./machine.jsx"
import { History } from "./history.jsx"
import { CliLine, clock, useRead } from "./ui.jsx"
import { Upkeep } from "./upkeep.jsx"
import { Workspace } from "./workspace.jsx"

// No session: the page opened without a token, or the server refused the one this tab kept, as it does
// once agenv ui has started again. line is the command that opens a new one, with this window's flags
// when they were read.
export function NoSession({ ended = false, line = "agenv ui" }) {
  const title = ended ? "Session ended" : "No session"
  useEffect(() => { document.title = title + " · agenv" }, [title])
  return (
    <main class="lone">
      <h1>{title}</h1>
      <p role={ended ? "alert" : undefined}>{ended ? "agenv ui was started again, so this window's session has ended." : "This window has no session."} Run this to open a new one:</p>
      <CliLine line={line} name="the agenv ui command" />
    </main>
  )
}

// The facts agenv ui started with, read on their own and at once. While they are read, the same rows
// stand with the word reading, so the page below them does not move when they arrive; the header is
// busy until then.
function Header({ facts }) {
  const s = facts.data?.session
  if (!s && facts.phase === "failed") return (
    <header class="bar">
      <span class="wordmark">agenv</span>
      <span>The session facts could not be read: {facts.error.message}</span>
    </header>
  )
  const fact = (value) => (s ? value() : <span class="dim">reading</span>)
  return (
    <header class="bar" aria-busy={s ? undefined : "true"}>
      <span class="wordmark">agenv {s && <span class="dim">{s.version}</span>}</span>
      <dl class="facts" aria-label="Session">
        <div><dt>Machine</dt><dd>{fact(() => <><span class="shape" aria-hidden="true" />{s.machine} <span class="dim">(this one)</span></>)}</dd></div>
        <div><dt>Profile</dt><dd>{fact(() => <><span class="path mono">{s.dataRoot ?? "none chosen"}</span> <span class="dim">{s.isSnapshot ? "snapshot repository" : s.dataRoot ? "" : "save writes into the snapshot repository " + s.snapshotRoot}</span></>)}</dd></div>
        <div><dt>State</dt><dd>{fact(() => <span class="path mono">{s.stateRoot}</span>)}</dd></div>
        <div><dt>Secrets</dt><dd>{fact(() => (s.includeSecrets ? "included in save and load" : "not included"))}</dd></div>
      </dl>
    </header>
  )
}

function reopen(s) {
  return "agenv ui" + (s?.dataRoot ? " --data-root " + (/\s/.test(s.dataRoot) ? '"' + s.dataRoot + '"' : s.dataRoot) : "") + (s?.includeSecrets ? " --include-secrets" : "")
}

export function App() {
  const facts = useRead("/api/session")
  const status = useRead("/api/status")
  const [lost, setLost] = useState(null)
  useEffect(() => onConnection((kind) => setLost((l) => l ?? { kind, at: new Date() })), [])
  const session = facts.data?.session ?? null
  const machine = session?.machine
  useEffect(() => { if (machine) document.title = machine + " against the profile · agenv" }, [machine])
  if (lost?.kind === "ended") return <NoSession ended line={reopen(session)} />
  return (
    <div class={lost ? "shell stopped" : "shell"}>
      <a class="skip" href="#ledger-title">Skip to the ledger</a>
      <Header facts={facts} />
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
