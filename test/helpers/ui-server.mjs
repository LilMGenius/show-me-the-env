// One local UI server for the whole file that imports this, over a stand-in engine that records each call.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before } from "node:test"
import { startUiServer } from "../../src/ui/server.mjs"

export const tmp = mkdtempSync(path.join(os.tmpdir(), "agenv-ui-"))
export const dist = path.join(tmp, "dist")
mkdirSync(path.join(dist, "assets"), { recursive: true })
writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>agenv</title><script type=module src=/assets/app.js></script>")
writeFileSync(path.join(dist, "assets", "app.js"), "export {}")
writeFileSync(path.join(tmp, "outside.txt"), "outside-the-dist")

export function fakeEngine() {
  const calls = []
  const digest = "a".repeat(64)
  const rec = (name, value) => async (arg) => { calls.push({ name, arg }); return typeof value === "function" ? value(arg) : value }
  return {
    calls,
    digest,
    session: rec("session", { status: "satisfied", session: { machine: "sample-desk" } }),
    status: rec("status", { status: "satisfied", tools: [] }),
    recommendations: rec("recommendations", { recommendations: [] }),
    savePreview: rec("savePreview", { status: "needs-consent", preview: { digest, changes: [] } }),
    saveApply: rec("saveApply", ({ digest: d }) => (d === digest ? { status: "changed", written: ["x"] } : { status: "needs-consent", stale: true, preview: { digest } })),
    loadPlan: rec("loadPlan", { status: "needs-consent", plan: { digest, actions: [] } }),
    loadApply: rec("loadApply", ({ digest: d }) => (d === digest ? { status: "changed", results: [] } : { status: "needs-consent", stale: true, plan: { digest } })),
    loadScopes: rec("loadScopes", { status: "satisfied", scopes: [{ name: "build-image" }, { name: "broken", error: "scopes/broken.json is not JSON" }] }),
    journal: rec("journal", { runs: [] }),
    tags: rec("tags", { status: "satisfied", tags: [], retention: { prune: [], nextSync: [] }, others: [] }),
    tagsCreatePlan: rec("tagsCreatePlan", { status: "needs-consent", preview: { digest, name: "20261211-101500" } }),
    tagsCreateApply: rec("tagsCreateApply", ({ digest: d }) => (d === digest ? { status: "changed", tag: { name: "20261211-101500" } } : { status: "needs-consent", preview: { digest } })),
    tagsPrunePlan: rec("tagsPrunePlan", { status: "needs-consent", preview: { digest, delete: [] } }),
    tagsPruneApply: rec("tagsPruneApply", ({ digest: d }) => (d === digest ? { status: "changed", deleted: [] } : { status: "needs-consent", preview: { digest } })),
    catalog: rec("catalog", { status: "satisfied", entries: [] }),
    adoptPlan: rec("adoptPlan", { status: "needs-consent", plan: { digest, actions: [] } }),
    adoptApply: rec("adoptApply", ({ digest: d }) => (d === digest ? { status: "changed" } : { status: "needs-consent", plan: { digest } })),
    followCheck: rec("followCheck", { status: "satisfied", follow: { status: "current" } }),
    followApply: rec("followApply", ({ digest: d }) => (d === digest ? { status: "changed" } : { status: "needs-consent", plan: { digest } })),
    followSettings: rec("followSettings", { status: "changed" }),
    contributions: rec("contributions", { drafts: [] }),
    contributeSend: rec("contributeSend", ({ digest: d }) => (d === digest ? { status: "changed", ref: "https://example.invalid/1" } : { status: "needs-consent", reason: "stale" })),
    contributeWithdraw: rec("contributeWithdraw", { status: "changed" }),
  }
}

export function send(port, { method = "GET", path: p = "/", headers = {}, body, host } = {}) {
  return new Promise((resolve, reject) => {
    const h = { Host: host ?? "127.0.0.1:" + port, ...headers }
    if (body !== undefined && h["Content-Length"] === undefined) h["Content-Length"] = Buffer.byteLength(body)
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: h, setHost: false }, (res) => {
      const chunks = []
      res.on("data", (c) => chunks.push(c))
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }))
    })
    r.on("error", reject)
    if (body !== undefined) r.write(body)
    r.end()
  })
}

export let server, engine, logDir
export const auth = () => ({ Authorization: "Bearer " + server.secret })
export const origin = () => "http://127.0.0.1:" + server.port
export const post = (p, body, headers = {}) => send(server.port, { method: "POST", path: p, body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json", Origin: origin(), ...auth(), ...headers } })
export const mutations = () => engine.calls.filter((c) => /Apply$|^followCheck$|^followSettings$|^contribute(Send|Withdraw)$/.test(c.name))

before(async () => {
  engine = fakeEngine()
  logDir = path.join(tmp, "logs")
  server = await startUiServer({ engine, distDir: dist, logDir })
})
after(async () => { await server.close(); rmSync(tmp, { recursive: true, force: true }) })
