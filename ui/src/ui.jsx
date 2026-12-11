// The small parts every area of the screen shares: a read that shows its own state, a confirm step
// that holds focus, a command line with its copy control and a closed section that reads on open.
import { useEffect, useRef, useState } from "preact/hooks"
import { ApiError, read } from "./api.js"
import { engineSentence } from "./plan.js"

// A read is idle until asked, reading, done with the engine's answer, or failed with a sentence. With
// the server gone, what it read last stays (the page says the server stopped).
export function useRead(path, { now = true } = {}) {
  const [state, setState] = useState({ phase: now ? "reading" : "idle", data: null, error: null, at: null })
  const reload = () => {
    setState((s) => ({ ...s, phase: "reading", error: null }))
    return read(path).then(
      (data) => setState({ phase: "done", data, error: null, at: new Date() }),
      (error) => setState((s) => (error.kind === "offline" && s.data ? { ...s, phase: "done" } : { ...s, phase: "failed", error, at: new Date() })),
    )
  }
  useEffect(() => { if (now) reload() }, [path])
  return { ...state, reload }
}

// Times in this machine's zone, the same digits whatever the browser's language.
const two = (n) => String(n).padStart(2, "0")
export const clock = (d) => (d ? two(d.getHours()) + ":" + two(d.getMinutes()) + ":" + two(d.getSeconds()) : "")
export const stamp = (d) => d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()) + " " + clock(d)

// A read that failed, or an engine answer that says it could not read: the engine's own sentence.
export function Unread({ what, state, body }) {
  const sentence = state?.error ? state.error.message : engineSentence(body)
  return <p class="note" role="alert">{what} could not be read: {sentence}</p>
}

// Wraps one read's phases: reading says what it reads, a failure says why, done draws children.
export function Reading({ what, state, children }) {
  if (state.phase === "reading" && !state.data) return <p class="dim" role="status">Reading {what}.</p>
  if (state.phase === "failed") return <Unread what={what} state={state} />
  if (!state.data) return null
  return children(state.data)
}

// A section closed by default; nothing inside it is drawn or read before it first opens.
export function Fold({ id, title, summary, onOpen, inner = false, children }) {
  const [opened, setOpened] = useState(false)
  const toggle = (e) => { if (e.currentTarget.open && !opened) { setOpened(true); onOpen?.() } }
  return (
    <details class={inner ? "fold inner" : "fold"} id={id} onToggle={toggle}>
      <summary><span class="fold-title">{title}</span>{summary && <span class="dim fold-sum">{summary}</span>}</summary>
      <div class="fold-body">{opened ? children : null}</div>
    </details>
  )
}

// A command line as the CLI takes it, with a copy control named after the command.
export function CliLine({ line, name }) {
  const [copied, setCopied] = useState(null)
  const copy = () => navigator.clipboard.writeText(line).then(() => setCopied("Copied."), () => setCopied("Copying failed; select the line to copy it."))
  return (
    <div class="cli">
      <code>{line}</code>
      <button type="button" class="quiet small" aria-label={"Copy " + name} onClick={copy}>Copy</button>
      <span class="dim small-note" role="status">{copied}</span>
    </div>
  )
}

// Seconds since active turned true, counted while it stays true; 0 otherwise.
export function useElapsed(active) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    setSeconds(0)
    if (!active) return undefined
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [active])
  return seconds
}

// A block that takes focus when it appears, so a keyboard or screen reader lands on the result.
export function useArrival() {
  const ref = useRef(null)
  useEffect(() => { ref.current?.focus() }, [])
  return ref
}

// The step between pressing an action and running it: focus moves to the question, Cancel returns it
// to the action, and the action runs only from the confirm key. run returns a promise; while it
// runs both keys stay in place and are disabled, and the time it has taken is shown. A destructive
// action is drawn as an outline, apart from the filled approval.
export function Confirm({ action, question, confirm, note, run, disabled = false, destructive = false }) {
  const [step, setStep] = useState("idle")
  const questionRef = useRef(null)
  const actionRef = useRef(null)
  const seconds = useElapsed(step === "busy")
  useEffect(() => { if (step === "confirm") questionRef.current?.focus() }, [step])
  const cancel = () => { setStep("idle"); requestAnimationFrame(() => actionRef.current?.focus()) }
  const go = async () => {
    setStep("busy")
    try { await run() } finally { setStep("idle") }
  }
  if (step === "idle") return <button type="button" class={destructive ? undefined : "primary"} ref={actionRef} disabled={disabled} onClick={() => setStep("confirm")}>{action}</button>
  return (
    <div class="confirm" role="group" aria-label={question}>
      <p class="confirm-q" tabIndex={-1} ref={questionRef}><strong>{question}</strong></p>
      {note && <p class="dim">{note}</p>}
      <div class="actions">
        <button type="button" onClick={cancel} disabled={step === "busy"}>Cancel</button>
        <button type="button" class={destructive ? "danger" : "primary"} onClick={go} disabled={step === "busy"} aria-busy={step === "busy" ? "true" : undefined}>{confirm}</button>
      </div>
      {step === "busy" && <p class="dim" role="status">Running{seconds ? " for " + seconds + " s" : ""}. This takes as long as the same command takes in a terminal.</p>}
    </div>
  )
}

// How a change ended, as the engine answered it: its lines, or the sentence of the failure.
export function Outcome({ result }) {
  if (!result) return null
  if (result instanceof ApiError) return <p class="note" role="alert">{result.message}</p>
  return (
    <div class="note" role="status">
      <ul class="plain">{(result.lines ?? []).map((l, i) => <li key={i}>{l}</li>)}</ul>
    </div>
  )
}
