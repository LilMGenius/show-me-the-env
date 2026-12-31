// The routes for profiles, scopes, follow settings and contributions, under the same contract as every other route.
import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { auth, engine, mutations, origin, post, send, server } from "./helpers/ui-server.mjs"

describe("profiles", () => {
  test("an adoption plan is read for the one profile named", async () => {
    const r = await send(server.port, { path: "/api/adopt/plan?profile=sample-setup", headers: auth() })
    assert.equal(r.status, 200)
    assert.deepEqual(engine.calls.at(-1), { name: "adoptPlan", arg: "sample-setup" })
  })

  for (const q of ["", "?profile=", "?profile=..%2Fx", "?profile=Sample", "?profile=a&profile=b", "?profile=a&x=1", "?id=a"]) {
    test("adopt plan query " + JSON.stringify(q) + " is refused before the engine runs", async () => {
      const before = engine.calls.length
      const r = await send(server.port, { path: "/api/adopt/plan" + q, headers: auth() })
      assert.equal(r.status, 400)
      assert.equal(engine.calls.length, before)
    })
  }

  test("a query on any other read is refused", async () => {
    const r = await send(server.port, { path: "/api/status?profile=sample-setup", headers: auth() })
    assert.equal(r.status, 400)
  })

  test("the profile's scopes are a read: the secret is required, a query and a POST are refused", async () => {
    assert.equal((await send(server.port, { path: "/api/load/scopes" })).status, 401)
    assert.equal((await send(server.port, { path: "/api/load/scopes?scope=build-image", headers: auth() })).status, 400)
    assert.equal((await post("/api/load/scopes", { digest: engine.digest })).status, 405)
    const before = engine.calls.length
    const r = await send(server.port, { path: "/api/load/scopes", headers: auth() })
    assert.equal(r.status, 200)
    assert.deepEqual(JSON.parse(r.text).scopes.map((s) => s.name), ["build-image", "broken"])
    assert.deepEqual(engine.calls.slice(before).map((c) => c.name), ["loadScopes"])
  })

  test("a load plan may name one scope, and its approval carries the same scope", async () => {
    assert.equal((await send(server.port, { path: "/api/load/plan?scope=build-image", headers: auth() })).status, 200)
    assert.deepEqual(engine.calls.at(-1), { name: "loadPlan", arg: "build-image" })
    const before = engine.calls.length
    for (const q of ["?scope=", "?scope=..%2Fx", "?scope=Build", "?scope=a&scope=b", "?profile=a"]) assert.equal((await send(server.port, { path: "/api/load/plan" + q, headers: auth() })).status, 400, q)
    assert.equal(engine.calls.length, before)
    assert.equal((await post("/api/load/apply", { scope: "build-image", digest: engine.digest })).status, 200)
    assert.deepEqual(engine.calls.at(-1), { name: "loadApply", arg: { scope: "build-image", digest: engine.digest } })
    const changes = mutations().length
    for (const body of [{ scope: "build-image" }, { scope: "../x", digest: engine.digest }, { scope: "build-image", digest: engine.digest, jobs: 2 }]) assert.equal((await post("/api/load/apply", body)).status, 400, JSON.stringify(body))
    assert.equal(mutations().length, changes)
  })

  test("adopt and follow apply take exactly a profile and the digest, and a stale one is a conflict", async () => {
    assert.equal((await post("/api/adopt/apply", { profile: "sample-setup", digest: engine.digest })).status, 200)
    assert.deepEqual(engine.calls.at(-1).arg, { profile: "sample-setup", digest: engine.digest })
    assert.equal((await post("/api/follow/apply", { profile: "sample-setup", digest: "b".repeat(64) })).status, 409)
  })

  for (const body of [{ digest: "a".repeat(64) }, { profile: "sample-setup" }, { profile: "sample-setup", digest: "a".repeat(64), approve: true }, { profile: "../x", digest: "a".repeat(64) }]) {
    test("adopt apply refuses " + JSON.stringify(body).slice(0, 50), async () => {
      const before = mutations().length
      assert.equal((await post("/api/adopt/apply", body)).status, 400)
      assert.equal(mutations().length, before)
    })
  }

  test("follow settings take stop or a known policy, one at a time", async () => {
    assert.equal((await post("/api/follow/settings", { profile: "sample-setup", stop: true })).status, 200)
    assert.deepEqual(engine.calls.at(-1).arg, { profile: "sample-setup", stop: true })
    assert.equal((await post("/api/follow/settings", { profile: "sample-setup", policy: "compatible-auto" })).status, 200)
    const before = mutations().length
    for (const body of [{ profile: "sample-setup", policy: "always" }, { profile: "sample-setup", stop: false }, { profile: "sample-setup", stop: true, policy: "review" }, { profile: "sample-setup" }]) assert.equal((await post("/api/follow/settings", body)).status, 400, JSON.stringify(body))
    assert.equal(mutations().length, before)
  })

  test("checking for an update is a change, so it needs the origin", async () => {
    const before = mutations().length
    const r = await send(server.port, { method: "POST", path: "/api/follow/check", body: JSON.stringify({ profile: "sample-setup" }), headers: { "Content-Type": "application/json", ...auth() } })
    assert.equal(r.status, 403)
    assert.equal(mutations().length, before)
    assert.equal((await post("/api/follow/check", { profile: "sample-setup" })).status, 200)
  })
})


describe("contributions", () => {
  const id = "c-0123456789abcdef"
  test("drafts are read without a query", async () => {
    assert.equal((await send(server.port, { path: "/api/contributions", headers: auth() })).status, 200)
    assert.equal(engine.calls.at(-1).name, "contributions")
  })

  test("send takes exactly a draft id and the preview digest, and a stale preview is a conflict", async () => {
    assert.equal((await post("/api/contribute/send", { id, digest: engine.digest })).status, 200)
    assert.deepEqual(engine.calls.at(-1), { name: "contributeSend", arg: { id, digest: engine.digest } })
    assert.equal((await post("/api/contribute/send", { id, digest: "b".repeat(64) })).status, 409)
  })

  test("withdraw takes exactly a draft id", async () => {
    assert.equal((await post("/api/contribute/withdraw", { id })).status, 200)
    assert.deepEqual(engine.calls.at(-1), { name: "contributeWithdraw", arg: { id } })
  })

  for (const body of [{ id: "../c-0123456789abcdef", digest: "a".repeat(64) }, { id: "c-0123", digest: "a".repeat(64) }, { id, digest: "a".repeat(64), head: "main" }, { digest: "a".repeat(64) }]) {
    test("send refuses " + JSON.stringify(body).slice(0, 60), async () => {
      const before = mutations().length
      assert.equal((await post("/api/contribute/send", body)).status, 400)
      assert.equal(mutations().length, before)
    })
  }

  test("a send without the page's origin never reaches the engine", async () => {
    const before = mutations().length
    const r = await send(server.port, { method: "POST", path: "/api/contribute/send", body: JSON.stringify({ id, digest: engine.digest }), headers: { "Content-Type": "application/json", ...auth(), Origin: "http://evil.example" } })
    assert.equal(r.status, 403)
    assert.equal(mutations().length, before)
  })
})
