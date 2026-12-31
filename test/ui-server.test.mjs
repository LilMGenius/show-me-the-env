// The loopback contract of the local UI server: every request must name the exact host, every API
// call the per-launch secret, every change the exact origin and the digest the engine computed;
// anything else is refused and changes nothing.
import assert from "node:assert/strict"
import { readFileSync, readdirSync, writeFileSync, mkdtempSync } from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { describe, test } from "node:test"
import { startUiServer } from "../src/ui/server.mjs"
import { ui } from "../src/ui/command.mjs"
import { auth, dist, engine, fakeEngine, logDir, mutations, origin, post, send, server, tmp } from "./helpers/ui-server.mjs"

// Today in a zone, by the platform's own clock; no zone is this machine's. The log day is the
// profile's (snapshotTags.timeZone), else this machine's. Two zones 25 hours apart never share a
// date, so a log that ignored its zone fails one of them at any hour.
const dayIn = (zone) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
const ZONES = ["Pacific/Kiritimati", "Pacific/Pago_Pago"]

describe("binding and host", () => {
  test("listens on 127.0.0.1 with an OS-assigned port", () => {
    assert.equal(server.address.address, "127.0.0.1")
    assert.ok(server.port > 0)
    assert.match(server.url, new RegExp("^http://127\\.0\\.0\\.1:" + server.port + "/#token="))
  })

  test("no non-loopback interface reaches it", async (t) => {
    const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => i.address)
    if (!ips.length) return t.skip("this machine has no non-loopback IPv4 interface")
    for (const ip of ips) {
      const err = await new Promise((resolve) => { const s = net.connect({ host: ip, port: server.port }, () => { s.destroy(); resolve(null) }); s.on("error", (e) => resolve(e.code)) })
      assert.ok(err, "connected through " + ip)
    }
  })

  for (const host of ["evil.example", "localhost", "evil.example:PORT", "localhost:PORT", "127.0.0.1:1", "127.0.0.1:PORT.evil.example", "[::1]:PORT", ""]) {
    test("refuses Host " + JSON.stringify(host) + " even for the static page", async () => {
      const before = engine.calls.length
      for (const p of ["/", "/api/status"]) {
        const r = await send(server.port, { path: p, host: host.replace("PORT", server.port), headers: auth() })
        assert.equal(r.status, 421, p)
        assert.ok(!r.text.includes("agenv</title>"))
      }
      assert.equal(engine.calls.length, before)
    })
  }
})

describe("per-launch secret", () => {
  test("the secret has 256 random bits", () => assert.ok(Buffer.from(server.secret, "base64url").length >= 32))

  for (const [label, value] of [["missing", undefined], ["malformed", "Basic abc"], ["wrong", "Bearer " + "x".repeat(43)], ["empty bearer", "Bearer "], ["secret in another scheme", () => "Token " + server.secret]]) {
    test(label + " authorization is refused before the engine runs", async () => {
      const before = engine.calls.length
      const headers = value === undefined ? {} : { Authorization: typeof value === "function" ? value() : value }
      const r = await send(server.port, { path: "/api/status", headers })
      assert.equal(r.status, 401)
      assert.equal(engine.calls.length, before)
      assert.ok(!r.text.includes("satisfied"))
    })
  }

  test("a previous launch's secret is refused", async () => {
    const old = await startUiServer({ engine: fakeEngine(), distDir: dist, logDir: path.join(tmp, "logs-old") })
    const stale = old.secret
    await old.close()
    const r = await send(server.port, { path: "/api/status", headers: { Authorization: "Bearer " + stale } })
    assert.equal(r.status, 401)
    assert.notEqual(stale, server.secret)
  })

  test("the secret in the query string is not accepted", async () => {
    const r = await send(server.port, { path: "/api/status?token=" + server.secret })
    assert.equal(r.status, 401)
  })

  test("the right secret reads status", async () => {
    const r = await send(server.port, { path: "/api/status", headers: auth() })
    assert.equal(r.status, 200)
    assert.equal(JSON.parse(r.text).status, "satisfied")
  })
})

describe("origin and mutations", () => {
  for (const o of [undefined, "null", "http://evil.example", "http://127.0.0.1:1", "http://localhost:PORT", "http://127.0.0.1:PORT.evil.example", "https://127.0.0.1:PORT"]) {
    test("refuses Origin " + JSON.stringify(o) + " on a change", async () => {
      const before = mutations().length
      const headers = { "Content-Type": "application/json", ...auth() }
      if (o !== undefined) headers.Origin = o.replace("PORT", server.port)
      const r = await send(server.port, { method: "POST", path: "/api/save/apply", body: JSON.stringify({ digest: engine.digest }), headers })
      assert.equal(r.status, 403)
      assert.equal(mutations().length, before)
    })
  }

  test("a form-encoded submission is refused", async () => {
    const before = mutations().length
    const r = await post("/api/load/apply", "digest=" + engine.digest, { "Content-Type": "application/x-www-form-urlencoded" })
    assert.equal(r.status, 415)
    assert.equal(mutations().length, before)
  })

  test("an oversized body is refused", async () => {
    const before = mutations().length
    const r = await post("/api/save/apply", JSON.stringify({ digest: engine.digest, pad: "x".repeat(70_000) }))
    assert.equal(r.status, 413)
    assert.equal(mutations().length, before)
  })

  for (const body of ["{", JSON.stringify({}), JSON.stringify({ digest: 5 }), JSON.stringify({ digest: "ZZ" }), JSON.stringify({ digest: "a".repeat(64), approve: true }), JSON.stringify([])]) {
    test("refuses body " + body.slice(0, 30), async () => {
      const before = mutations().length
      const r = await post("/api/save/apply", body)
      assert.equal(r.status, 400)
      assert.equal(mutations().length, before)
    })
  }

  test("a stale digest is passed to the engine as sent and its refusal is a conflict", async () => {
    const stale = "b".repeat(64)
    const r = await post("/api/load/apply", { digest: stale })
    assert.equal(r.status, 409)
    assert.equal(engine.calls.at(-1).name, "loadApply")
    assert.deepEqual(engine.calls.at(-1).arg, { digest: stale })
    assert.equal(JSON.parse(r.text).plan.digest, engine.digest)
  })

  test("the digest the engine computed applies", async () => {
    const r = await post("/api/save/apply", { digest: engine.digest })
    assert.equal(r.status, 200)
    assert.equal(JSON.parse(r.text).status, "changed")
  })

  test("a load that finds only a step for the person left is an answer, not a failure", async () => {
    const usual = engine.loadApply
    try {
      for (const status of ["needs-restart", "needs-command"]) {
        engine.loadApply = async () => ({ status, exitCode: 3 })
        const r = await post("/api/load/apply", { digest: engine.digest })
        assert.deepEqual([r.status, JSON.parse(r.text).status], [200, status])
      }
    } finally { engine.loadApply = usual }
  })
})

describe("no CORS and side-effect-free reads", () => {
  test("a preflight is refused without CORS headers", async () => {
    const r = await send(server.port, { method: "OPTIONS", path: "/api/save/apply", headers: { Origin: "http://evil.example", "Access-Control-Request-Method": "POST" } })
    assert.equal(r.status, 405)
    assert.ok(!Object.keys(r.headers).some((h) => h.startsWith("access-control-")))
  })

  test("no response carries a CORS permission", async () => {
    for (const p of ["/", "/api/status", "/api/save/preview"]) {
      const r = await send(server.port, { path: p, headers: { ...auth(), Origin: "http://evil.example" } })
      assert.ok(!Object.keys(r.headers).some((h) => h.startsWith("access-control-")), p)
    }
  })

  test("GET and HEAD on a change route change nothing", async () => {
    const before = mutations().length
    for (const method of ["GET", "HEAD"]) {
      const r = await send(server.port, { method, path: "/api/load/apply", headers: auth() })
      assert.equal(r.status, 405)
    }
    assert.equal(mutations().length, before)
  })

  test("every read route calls only read operations", async () => {
    const before = mutations().length
    for (const p of ["/api/session", "/api/status", "/api/recommendations", "/api/save/preview", "/api/load/plan", "/api/load/scopes", "/api/journal", "/api/tags", "/api/tags/create/plan", "/api/tags/prune/plan", "/api/catalog", "/api/adopt/plan?profile=sample-setup"]) {
      const r = await send(server.port, { path: p, headers: auth() })
      assert.equal(r.status, 200, p)
    }
    assert.equal(mutations().length, before)
  })

  test("the profile tags are a read: the secret is required, a query and a POST are refused", async () => {
    assert.equal((await send(server.port, { path: "/api/tags" })).status, 401)
    assert.equal((await send(server.port, { path: "/api/tags?commit=HEAD", headers: auth() })).status, 400)
    assert.equal((await post("/api/tags", { digest: engine.digest })).status, 405)
    const before = engine.calls.length
    assert.equal((await send(server.port, { path: "/api/tags", headers: auth() })).status, 200)
    assert.deepEqual(engine.calls.slice(before).map((c) => c.name), ["tags"])
  })

  test("tag create and prune apply only the digest they were shown, and a stale one is a conflict", async () => {
    for (const kind of ["create", "prune"]) {
      const name = "tags" + kind[0].toUpperCase() + kind.slice(1) + "Apply"
      assert.equal((await post("/api/tags/" + kind + "/apply", { digest: engine.digest })).status, 200)
      assert.deepEqual(engine.calls.at(-1), { name, arg: { digest: engine.digest } })
      assert.equal((await post("/api/tags/" + kind + "/apply", { digest: "b".repeat(64) })).status, 409)
      const before = mutations().length
      for (const body of [{}, { digest: "short" }, { digest: engine.digest, commit: "HEAD" }]) assert.equal((await post("/api/tags/" + kind + "/apply", body)).status, 400, JSON.stringify(body))
      assert.equal((await post("/api/tags/" + kind + "/apply", { digest: engine.digest }, { Origin: "http://evil.example" })).status, 403)
      assert.equal((await send(server.port, { method: "GET", path: "/api/tags/" + kind + "/apply", headers: auth() })).status, 405)
      assert.equal(mutations().length, before)
    }
  })

  test("POST on a read route is refused", async () => {
    const r = await post("/api/status", { digest: engine.digest })
    assert.equal(r.status, 405)
  })
})

describe("static files", () => {
  test("the page is served with a restrictive policy and without the secret", async () => {
    const r = await send(server.port, { path: "/" })
    assert.equal(r.status, 200)
    assert.match(r.headers["content-type"], /^text\/html/)
    const csp = r.headers["content-security-policy"]
    for (const d of ["default-src 'none'", "script-src 'self'", "connect-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"]) assert.ok(csp.includes(d), d)
    assert.equal(r.headers["x-frame-options"], "DENY")
    assert.equal(r.headers["x-content-type-options"], "nosniff")
    assert.equal(r.headers["referrer-policy"], "no-referrer")
    assert.ok(!r.text.includes(server.secret))
  })

  test("a script is served as JavaScript", async () => {
    const r = await send(server.port, { path: "/assets/app.js" })
    assert.equal(r.status, 200)
    assert.match(r.headers["content-type"], /^text\/javascript/)
  })

  for (const p of ["/../outside.txt", "/%2e%2e/outside.txt", "/assets/..%2f..%2foutside.txt", "/assets/..%5c..%5coutside.txt", "/..\\outside.txt", "/%00", "//etc/passwd", "/C:/Windows/win.ini"]) {
    test("path " + p + " never leaves the build", async () => {
      const r = await send(server.port, { path: p })
      assert.ok(r.status === 404 || r.status === 400, r.status + " " + p)
      assert.ok(!r.text.includes("outside-the-dist"))
    })
  }
})

describe("server log", () => {
  test("one JSON line per request in the day's file, without the secret or the body", async () => {
    const marker = "c".repeat(64)
    const file = path.join(logDir, "ui-" + dayIn() + ".jsonl")
    const count = () => readFileSync(file, "utf8").trim().split("\n").length
    await send(server.port, { path: "/api/status", headers: auth() })
    const n = count()
    await post("/api/save/apply", { digest: marker })
    await send(server.port, { path: "/api/status" })
    const lines = readFileSync(file, "utf8").trim().split("\n")
    assert.equal(lines.length, n + 2)
    const [a, b] = lines.slice(-2).map((l) => JSON.parse(l))
    assert.deepEqual([a.method, a.route, a.status, a.outcome], ["POST", "/api/save/apply", 409, "conflict"])
    assert.deepEqual([b.route, b.status, b.outcome, b.error], ["/api/status", 401, "refused", "missing or wrong authorization"])
    assert.ok(typeof a.durationMs === "number" && a.at)
    const all = readdirSync(logDir).map((f) => readFileSync(path.join(logDir, f), "utf8")).join("")
    assert.ok(!all.includes(server.secret))
    assert.ok(!all.includes(marker))
  })

  test("an engine failure is logged with its cause and answered without internals", async () => {
    const broken = { ...fakeEngine(), status: async () => { throw Object.assign(new Error("git exited 128"), { code: "EGIT" }) } }
    const dir = path.join(tmp, "logs-broken")
    const s = await startUiServer({ engine: broken, distDir: dist, logDir: dir })
    try {
      const r = await send(s.port, { path: "/api/status", headers: { Authorization: "Bearer " + s.secret } })
      assert.equal(r.status, 500)
      assert.ok(!r.text.includes("git exited"))
      const line = JSON.parse(readFileSync(path.join(dir, "ui-" + dayIn() + ".jsonl"), "utf8").trim().split("\n").at(-1))
      assert.equal(line.outcome, "error")
      assert.equal(line.error, "EGIT: git exited 128")
    } finally { await s.close() }
  })

  test("each server names its log file by the day in the zone it was given", async () => {
    for (const zone of ZONES) {
      const dir = path.join(tmp, "logs-zone-" + zone.split("/")[1])
      const s = await startUiServer({ engine: fakeEngine(), distDir: dist, logDir: dir, timeZone: zone })
      try {
        await send(s.port, { path: "/" })
        assert.deepEqual(readdirSync(dir), ["ui-" + dayIn(zone) + ".jsonl"], zone)
      } finally { await s.close() }
    }
  })

  test("agenv ui writes its log in the zone its profile names", async () => {
    for (const zone of ZONES) {
      const root = mkdtempSync(path.join(tmp, "profile-"))
      writeFileSync(path.join(root, "manifest.json"), JSON.stringify({ snapshotTags: { timeZone: zone } }))
      const stateRoot = path.join(root, "state")
      let release
      const stop = new Promise((resolve) => { release = resolve })
      let printed = ""
      const running = ui({ "data-root": root, "no-open": true }, { stateRoot, env: {}, platform: process.platform, home: root }, { out: { write: (s) => { printed += s } }, stop })
      let port = null
      for (let i = 0; i < 200 && !port; i++) {
        port = Number(printed.match(/127\.0\.0\.1:(\d+)/)?.[1]) || null
        if (!port) await new Promise((resolve) => setTimeout(resolve, 25))
      }
      assert.ok(port, "agenv ui printed no address: " + printed)
      await send(port, { path: "/" })
      release()
      await running
      assert.deepEqual(readdirSync(path.join(stateRoot, "logs", "ui")), ["ui-" + dayIn(zone) + ".jsonl"], zone)
    }
  })
})

describe("shutdown", () => {
  test("a closed server accepts no connection", async () => {
    const s = await startUiServer({ engine: fakeEngine(), distDir: dist, logDir: path.join(tmp, "logs-closed") })
    const port = s.port
    await s.close()
    await assert.rejects(send(port, { path: "/" }))
  })
})
