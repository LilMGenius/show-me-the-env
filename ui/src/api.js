// Every call carries the launch secret as a bearer token; the browser adds the page's Origin to
// each POST, which the server requires. agenv ui opens the page with the secret in its #token=
// fragment. The page reads it once, keeps it in this tab's sessionStorage, so a reload on this PC
// keeps the session, and removes it from the address bar. Nothing else holds it: no localStorage, no
// cookie, no address after that first read. A 401 (agenv ui started again with a new secret) drops it.
// A browser that blocks site data refuses every storage call; the token then lives in this page only,
// and a reload finds no session.
const KEPT = "agenv-ui-token"
let token = null

function stored(use) {
  try { return use(sessionStorage) } catch (e) { if (e instanceof DOMException) return null; throw e }
}

export function takeToken() {
  const m = location.hash.match(/^#token=([A-Za-z0-9_-]{43})$/)
  history.replaceState(null, "", location.pathname)
  if (m) stored((s) => s.setItem(KEPT, m[1]))
  token = m ? m[1] : stored((s) => s.getItem(KEPT))
  return token !== null
}

function forget() {
  token = null
  stored((s) => s.removeItem(KEPT))
}

// How a call ends without an answer: the server stopped (offline), the session ended (401), the
// plan changed since it was shown (409, with the current plan), the engine reported a failure (422,
// with its answer), or the server refused or failed the request (with its sentence).
export class ApiError extends Error {
  constructor(kind, message, body = null) { super(message); this.kind = kind; this.body = body }
}

// The two ends that hold for every request after them, told to whoever listens.
const listeners = new Set()
export const onConnection = (fn) => { listeners.add(fn); return () => listeners.delete(fn) }
const lost = (kind) => { for (const fn of listeners) fn(kind) }

const said = (body, status) => body?.error ?? (body?.lines?.length ? body.lines.join("; ") : "the server answered " + status)

async function call(path, init = {}) {
  let res
  try {
    res = await fetch(path, { ...init, headers: { ...(init.headers ?? {}), Authorization: "Bearer " + token }, cache: "no-store" })
  } catch {
    lost("stopped")
    throw new ApiError("offline", "agenv ui is not running any more.")
  }
  let body
  try { body = await res.json() } catch { throw new ApiError("server", "The server answered " + res.status + " with a body that is not JSON.") }
  if (res.ok) return body
  if (res.status === 401) { forget(); lost("ended"); throw new ApiError("session", "This window's session has ended.", body) }
  if (res.status === 409) throw new ApiError("stale", "The plan changed since it was shown. Nothing was written.", body)
  if (res.status === 422) throw new ApiError("failed", said(body, res.status), body)
  throw new ApiError(res.status >= 500 ? "server" : "refused", said(body, res.status), body)
}

export const read = (path) => call(path)
export const apply = (path, body) => call(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
