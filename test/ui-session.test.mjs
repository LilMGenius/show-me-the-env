// A reload keeps the session, on this PC and 127.0.0.1 only (founder ruling of 2026-12-11, ruling 2):
// the page reads the #token= fragment once, keeps the token in the tab's sessionStorage and removes it
// from the address bar, and a reload takes it from there; never localStorage, a cookie or the address
// after that first read. A server started again with a new secret answers 401, which clears the kept
// token and shows the no-session screen with the line that starts agenv ui. A fake engine answers;
// a real headless browser loads the committed ui/dist.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { startUiServer } from "../src/ui/server.mjs"
import { findBrowser, launchBrowser } from "./helpers/browser.mjs"
import { ROOT } from "./helpers/harness.mjs"

const exe = findBrowser()
const skip = exe ? false : "no Chrome or Edge on this machine to drive the screen"
const session = { machine: "sample-desk", dataRoot: "/profiles/sample", snapshotRoot: "/profiles/snapshot", isSnapshot: false, stateRoot: "/state/sample", includeSecrets: false, platform: "linux", version: "0.0.0" }
const none = { pinChanges: [], listChanges: [], listsSkipped: [], authRequirements: [], conflicts: [], refused: [], failures: [] }
const DIGEST = "9e8d7c6b" + "4".repeat(56)

// Each engine counts its calls, so a refusal can be told from a read.
function fakeEngine() {
  const calls = []
  const answer = (name, value) => async () => { calls.push(name); return value }
  return {
    calls,
    session: answer("session", { status: "satisfied", session }),
    status: answer("status", { status: "satisfied", inventory: { tools: [] }, signing: { status: "available" }, pending: [], problems: [], session }),
    savePreview: answer("savePreview", { status: "needs-consent", preview: { digest: DIGEST, changes: [{ path: "configs/sample.json", before: "a".repeat(64), after: "b".repeat(64) }], ...none }, lines: [] }),
    loadPlan: answer("loadPlan", { status: "needs-consent", plan: { digest: DIGEST, actions: [{ actionId: "l1", adapterId: "files", operation: "configure", target: "configs/sample.json", requires: "none" }] }, lines: [] }),
    loadScopes: answer("loadScopes", { status: "satisfied", scopes: [] }),
  }
}

// One address in front of whichever server runs now, as a server started again on the port it had
// before would be: the page keeps its origin while the secret behind it changes. Host and Origin are
// set to the server's own, which it requires of every request.
async function frontDoor() {
  let target = null
  const door = http.createServer((req, res) => {
    const own = "127.0.0.1:" + target.port
    const headers = { ...req.headers, host: own, ...(req.headers.origin ? { origin: "http://" + own } : {}) }
    const up = http.request({ host: "127.0.0.1", port: target.port, method: req.method, path: req.url, headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res) })
    up.on("error", () => { res.writeHead(502); res.end() })
    req.pipe(up)
  })
  await new Promise((resolve) => door.listen({ host: "127.0.0.1", port: 0 }, resolve))
  return {
    origin: "http://127.0.0.1:" + door.address().port,
    to: (server) => { target = server },
    close: () => new Promise((resolve) => { door.closeAllConnections(); door.close(() => resolve()) }),
  }
}

async function withBrowser(body) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "agenv-ui-session-"))
  const servers = []
  let b = null, door = null
  try {
    const start = async (engine) => { const s = await startUiServer({ engine, distDir: path.join(ROOT, "ui", "dist"), logDir: path.join(tmp, "logs-" + servers.length) }); servers.push(s); return s }
    b = await launchBrowser({ tmp: (name) => mkdtempSync(path.join(tmp, name + "-")) }, exe)
    door = await frontDoor()
    await body({ b, start, door })
  } finally {
    b?.close()
    await door?.close()
    for (const s of servers) await s.close()
    // Chrome's process tree can hold its profile folder for a few seconds after it is ended.
    rmSync(tmp, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 })
  }
}

const ready = (b) => b.waitFor("document.querySelector('#ledger') && document.querySelector('#ledger').getAttribute('aria-busy') !== 'true' && document.querySelector('#ledger').innerText.includes('configs/sample.json')")
const kept = (b) => b.evaluate("({ href: location.href, session: Object.values(sessionStorage), local: localStorage.length, cookie: document.cookie, lone: document.querySelector('main.lone')?.innerText ?? null })")

test("a reload keeps the session and the address bar never holds the token", { skip }, async () => {
  await withBrowser(async ({ b, start }) => {
    const server = await start(fakeEngine())
    const origin = "http://127.0.0.1:" + server.port
    await b.goto(server.url)
    assert.ok(await ready(b), "the ledger did not read on the first open")
    const opened = await kept(b)
    assert.equal(opened.href, origin + "/", "the address bar still holds the token after the first read")
    assert.deepEqual(opened.session, [server.secret], "the tab's sessionStorage does not hold the token")
    assert.deepEqual([opened.local, opened.cookie], [0, ""], "the token went into localStorage or a cookie")

    await b.reload()
    assert.ok(await ready(b), "the ledger did not read again after the reload: " + JSON.stringify((await kept(b)).lone))
    const reloaded = await kept(b)
    assert.equal(reloaded.lone, null, "the reload showed the no-session screen")
    assert.equal(reloaded.href, origin + "/")
    assert.deepEqual([reloaded.local, reloaded.cookie], [0, ""])
  })
})

test("a server started again with a new secret ends the kept session", { skip }, async () => {
  await withBrowser(async ({ b, start, door }) => {
    const first = await start(fakeEngine())
    door.to(first)
    await b.goto(door.origin + "/#token=" + first.secret)
    assert.ok(await ready(b), "the ledger did not read through the first server")
    assert.deepEqual((await kept(b)).session, [first.secret], "the tab's sessionStorage does not hold the token")

    await first.close()
    const engine = fakeEngine()
    const second = await start(engine)
    assert.notEqual(second.secret, first.secret)
    door.to(second)
    await b.reload()
    assert.ok(await b.waitFor("document.querySelector('main.lone')?.innerText.includes('agenv ui')"), "no no-session screen after the restart: " + (await b.evaluate("document.body.innerText")))
    const after = await kept(b)
    assert.deepEqual(after.session, [], "the refused token is still kept in the tab")
    assert.deepEqual([after.local, after.cookie], [0, ""])
    assert.deepEqual(engine.calls, [], "the new server ran the engine for a token it never issued")
  })
})

// A browser that blocks site data throws on every sessionStorage call (visual-qa review of 2026-12-11).
// The token still leaves the address bar and the screen still reads with it, kept in the page only, as
// before a reload could keep it; the reload then finds no session and says so.
test("a browser that blocks site data still opens the session and clears the address", { skip }, async () => {
  await withBrowser(async ({ b, start }) => {
    const server = await start(fakeEngine())
    await b.beforeLoad("Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('The operation is insecure.', 'SecurityError') } })")
    await b.goto(server.url)
    assert.ok(await ready(b), "the screen did not read with site data blocked: " + (await b.evaluate("document.body.innerText")))
    assert.equal(await b.evaluate("location.href"), "http://127.0.0.1:" + server.port + "/", "the address bar still holds the token")
    assert.deepEqual(await b.evaluate("[localStorage.length, document.cookie]"), [0, ""])
    await b.reload()
    assert.ok(await b.waitFor("document.querySelector('main.lone')?.innerText.includes('agenv ui')"), "the reload drew no no-session screen: " + (await b.evaluate("document.body.innerText")))
  })
})
