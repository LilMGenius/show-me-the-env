// The local window as a person uses it. Happy starts agenv ui on a disposable profile and home, then
// a real headless browser loads the profile onto the home through the ledger's one approval, saves a
// changed setting back, opens the runs, the catalog and the drafts, and sweeps 320 to 1920 px,
// keeping a JPEG of each view; every read must leave the profile, home and state untouched. Failure
// sends a change with a hostile Origin and with a stale plan digest, cancels a confirm step and names
// a missing tool: the window must refuse, change nothing and show the tool as missing.
import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import http from "node:http"
import path from "node:path"
import { ROOT } from "../helpers/harness.mjs"
import { findBrowser, launchBrowser } from "../helpers/browser.mjs"

export const name = "desktop-ui"
export const tier = "F"

const BIN = path.join(ROOT, "bin", "agenv.mjs")
const WIDTHS = [320, 768, 1280, 1920]
// A catalog tool the bare PATH below (System32 on Windows, an empty directory elsewhere) cannot reach;
// GitHub's Ubuntu runners keep gh in /usr/bin, so no system directory may stand in for it there.
const MISSING = "gh"
const READS = ["/api/status", "/api/recommendations", "/api/save/preview", "/api/load/plan", "/api/journal", "/api/tags"]
const put = (root, rel, text) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text) }
const q = (s) => JSON.stringify(s)

function treeDigest(root, skip = []) {
  const h = createHash("sha256")
  if (!existsSync(root)) return h.digest("hex")
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const f = path.join(d, e.name)
      if (skip.includes(f)) continue
      h.update(path.relative(root, f))
      if (e.isDirectory()) walk(f); else h.update(readFileSync(f))
    }
  }
  walk(root)
  return h.digest("hex")
}

export function setup(ctx, { tools = [], bare = false } = {}) {
  const catalogRoot = ctx.tmp("catalog")
  const home = ctx.tmp("home")
  const dataRoot = ctx.tmp("data")
  const stateRoot = path.join(ctx.tmp("state"), "s")
  put(dataRoot, "manifest.json", JSON.stringify({ files: [{ repo: "configs/tool/settings.json", live: "{HOME}/.tool/settings.json", rewritePaths: true }], dirs: [], tools }))
  put(dataRoot, "configs/tool/settings.json", '{"cache":"{{HOME_FS}}/.tool/cache"}')
  put(home, ".tool/settings.json", '{"cache":"old"}')
  const env = { ...ctx.env(), HOME: home, USERPROFILE: home, AGENV_STATE_ROOT: stateRoot, AGENV_CATALOG_ROOT: catalogRoot }
  delete env.AGENV_DATA_ROOT
  if (bare) {
    for (const k of Object.keys(env)) if (k.toUpperCase() === "PATH") delete env[k]
    env.PATH = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32") : ctx.tmp("empty-bin")
  }
  const trees = () => [treeDigest(home), treeDigest(dataRoot), treeDigest(stateRoot, [path.join(stateRoot, "logs")])].join(" ")
  return { home, dataRoot, stateRoot, catalogRoot, env, trees, logDir: path.join(stateRoot, "logs", "ui") }
}

export async function startUi(ctx, s, extra = []) {
  const argv = [process.execPath, BIN, "ui", "--data-root", s.dataRoot, "--no-open", ...extra]
  const child = spawn(argv[0], argv.slice(1), { env: s.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
  const record = { command: argv, start: new Date().toISOString(), end: null, exit: null, signal: null }
  let out = ""
  child.stdout.on("data", (b) => { out += b })
  child.stderr.on("data", (b) => { out += b })
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => { record.exit = code; record.signal = signal; record.end = new Date().toISOString(); resolve() }))
  const deadline = Date.now() + 30_000
  let m = null
  while (!(m = out.match(/running at (http:\/\/127\.0\.0\.1:(\d+)\/#token=([A-Za-z0-9_-]{43}))/)) && Date.now() < deadline && record.exit === null) await new Promise((r) => setTimeout(r, 100))
  const stop = async () => {
    if (record.exit === null && record.signal === null) {
      if (process.platform === "win32") spawnSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
      else child.kill("SIGTERM")
    }
    let timer
    await Promise.race([exited, new Promise((r) => { timer = setTimeout(r, 10_000) })])
    clearTimeout(timer)
    return record
  }
  ctx.check("ui-server-started", Boolean(m), { stdoutTail: m ? "running at http://127.0.0.1:" + m[2] + "/#token=<secret>" : out.slice(-400), exit: record.exit })
  if (!m) { await stop(); return null }
  return { url: m[1], port: Number(m[2]), secret: m[3], origin: "http://127.0.0.1:" + m[2], stop }
}

function send(port, { method = "GET", path: p = "/", headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const h = { Host: "127.0.0.1:" + port, ...headers }
    if (body !== undefined) h["Content-Length"] = Buffer.byteLength(body)
    const r = http.request({ host: "127.0.0.1", port, method, path: p, headers: h, setHost: false }, (res) => {
      const chunks = []
      res.on("data", (c) => chunks.push(c))
      res.on("end", () => { let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString("utf8")) } catch {} resolve({ status: res.statusCode, json }) })
    })
    r.on("error", (e) => resolve({ status: null, error: e.code }))
    if (body !== undefined) r.write(body)
    r.end()
  })
}
const auth = (srv) => ({ Authorization: "Bearer " + srv.secret })
const change = (srv, route, digest, origin = srv.origin) => send(srv.port, { method: "POST", path: route, body: JSON.stringify({ digest }), headers: { ...auth(srv), "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) } })

const clickButton = (b, label) => b.evaluate("(() => { const el = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === " + q(label) + "); if (!el || el.disabled) return false; el.click(); return true })()")
const clickStarting = (b, prefix) => b.evaluate("(() => { const el = [...document.querySelectorAll('main button')].find((x) => x.textContent.trim().startsWith(" + q(prefix) + ") && !x.disabled); if (!el) return null; el.click(); return el.textContent.trim() })()")
const heading = (b) => b.evaluate("document.querySelector('#ledger h1')?.textContent ?? null")
// The first screen is ready when the ledger has read both plans and drawn the chosen one.
export const ready = (b) => b.waitFor("document.querySelector('#ledger') && document.querySelector('#ledger').getAttribute('aria-busy') !== 'true' && !document.querySelector('#ledger [role=status]')?.textContent.startsWith('Reading') && document.querySelector('.bar:not([aria-busy]) .facts')")
const text = (b) => b.evaluate("document.body.innerText")
const ledgerText = (b) => b.evaluate("document.querySelector('#ledger')?.innerText ?? ''")
const confirming = (b) => b.waitFor("document.activeElement?.classList.contains('confirm-q')", 5000)
const badge = (b, id) => b.evaluate("document.querySelector('#" + id + " .badge.state')?.textContent ?? null")

// Chooses a direction on the ledger and waits for its plan.
async function direction(b, label) {
  await clickStarting(b, label)
  return b.waitFor("document.querySelector('#ledger [aria-pressed=true]')?.textContent.startsWith(" + q(label) + ")") && ready(b)
}

// Opens a closed section by its summary and waits until its reads are drawn.
async function openSection(b, id) {
  await b.evaluate("(() => { const d = document.querySelector('#" + id + "'); if (!d.open) d.querySelector('summary').click(); return true })()")
  return b.waitFor("document.querySelector('#" + id + "').open && !/Reading /.test(document.querySelector('#" + id + " .fold-body').innerText)")
}

// Found by a downstream project: no action twice on a view, and sort controls named apart.
async function viewActions(b) {
  return b.evaluate("(() => { const names = [...document.querySelectorAll('main button, main a[href]')].map((e) => (e.getAttribute('aria-label') || e.textContent).trim()); const sorts = [...document.querySelectorAll('[aria-sort], main button')].filter((e) => e.hasAttribute('aria-sort') || /sort/i.test(e.textContent)).map((e) => (e.getAttribute('aria-label') || e.textContent).trim()); const dup = (a) => a.filter((n, i) => a.indexOf(n) !== i); return { names, duplicates: dup(names), sortControls: sorts, sortDuplicates: dup(sorts) } })()")
}

async function sweep(ctx, b, label, dir, shots) {
  await b.evaluate("document.activeElement?.blur(); true")
  await b.colorScheme("light")
  for (const w of WIDTHS) {
    await b.viewport(w, w <= 768 ? 900 : 1000)
    await new Promise((r) => setTimeout(r, 150))
    const overflow = await b.evaluate("({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth })")
    const shot = await b.capture(path.join(dir, label + "-" + w + ".jpg"))
    shots.push({ view: label, width: w, ...shot, file: path.basename(shot.file), sha256: createHash("sha256").update(readFileSync(shot.file)).digest("hex") })
    ctx.check(label + "-fits-" + w, overflow.scroll <= overflow.client && Math.max(shot.width, shot.height) <= 1600, { ...overflow, image: [shot.width, shot.height] })
  }
  await b.viewport(1280, 1000)
  await b.colorScheme("dark")
  const dark = await b.capture(path.join(dir, label + "-dark-1280.jpg"))
  shots.push({ view: label + "-dark", width: 1280, ...dark, file: path.basename(dark.file) })
  await b.colorScheme("light")
}

function logLines(s) {
  if (!existsSync(s.logDir)) return []
  return readdirSync(s.logDir).flatMap((f) => readFileSync(path.join(s.logDir, f), "utf8").trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return { unreadable: l.length } } }))
}

async function cli(ctx, s, ...args) {
  const scoped = ["load", "save", "doctor"].includes(args[0]) ? ["--data-root", s.dataRoot] : []
  const r = await ctx.run(process.execPath, [BIN, ...args, ...scoped, "--json"], { env: s.env, timeoutMs: 120_000, expectExit: "any" })
  let json = null
  try { json = JSON.parse(r.stdout.toString("utf8")) } catch {}
  return { exit: r.record.exit, json }
}

// A disposable one-profile catalog. Its profile names no tool, so adopting it records the revision
// and permissions the person approved and installs nothing on the runner.
const PROFILE_ID = "sample-setup"
async function publishProfile(dir, permissions) {
  const { indexEntry } = await import("../../src/profiles/catalog.mjs")
  const { profileBytes } = await import("../../src/profiles/export.mjs")
  const { loadSupport } = await import("../../src/inventory.mjs")
  const here = { win32: "windows", darwin: "macos", linux: "linux" }[process.platform]
  const profile = { schemaVersion: 1, kind: "public-profile", id: PROFILE_ID, creator: "sample", authorshipKind: "original", license: "MIT", intendedWorkflow: "A disposable profile for the window's adoption test.", platforms: [{ os: here, arch: process.arch === "arm64" ? "arm64" : "x64" }], tools: [], settings: {}, permissions, collectionWindow: { maxAgeDays: 30 } }
  const bytes = Buffer.from(profileBytes(profile))
  mkdirSync(path.join(dir, PROFILE_ID), { recursive: true })
  writeFileSync(path.join(dir, PROFILE_ID, "profile.json"), bytes)
  writeFileSync(path.join(dir, "index.json"), JSON.stringify({ schemaVersion: 1, profiles: [indexEntry({ profile, bytes, rel: PROFILE_ID + "/profile.json", creatorApproved: true, support: loadSupport() })] }))
}
async function withUi(ctx, s, body) {
  const exe = findBrowser()
  if (!exe) return ctx.inconclusive("no Chrome or Edge on this machine to drive the window")
  const srv = await startUi(ctx, s)
  if (!srv) return
  let b = null
  try {
    try { b = await launchBrowser(ctx, exe) } catch (e) { ctx.check("browser-started", false, { exe, error: e.message }); return }
    ctx.check("browser-started", Boolean(b.product), { product: b.product })
    await body(srv, b)
  } finally {
    b?.close()
    const rec = await srv.stop()
    ctx.check("ui-server-stopped", rec.end !== null, { exit: rec.exit, signal: rec.signal, start: rec.start, end: rec.end })
    const lines = logLines(s)
    ctx.check("server-log-one-line-per-request", lines.length > 0 && lines.every((l) => l.route && typeof l.status === "number" && typeof l.durationMs === "number" && l.outcome) && !JSON.stringify(lines).includes(srv.secret), { lines: lines.length, routes: [...new Set(lines.map((l) => l.route))] })
  }
}

export async function happy(ctx) {
  const s = setup(ctx)
  const shots = []
  const dir = ctx.params.shots ? path.resolve(ctx.params.shots) : ctx.tmp("shots")
  mkdirSync(dir, { recursive: true })
  await publishProfile(s.catalogRoot, ["network"])
  await withUi(ctx, s, async (srv, b) => {
    const before = s.trees()
    const reads = []
    for (const r of READS) reads.push((await send(srv.port, { path: r, headers: auth(srv) })).status)
    ctx.check("reads-change-nothing", reads.every((x) => x === 200) && s.trees() === before, { statuses: reads })

    await b.viewport(1280, 1000)
    await b.colorScheme("light")
    await b.goto(srv.url)
    ctx.check("first-screen-ready", Boolean(await ready(b)), { heading: await heading(b) })
    const href = await b.evaluate("location.href")
    ctx.check("secret-cleared-from-address", href === srv.origin + "/", { href: href.replace(srv.secret, "<secret>") })
    const facts = await b.evaluate("document.querySelector('.bar:not([aria-busy]) .facts')?.innerText ?? ''")
    ctx.check("privacy-state-matches-configuration", facts.includes(s.dataRoot) && /Secrets\s+not included/.test(facts), { facts: facts.replace(s.dataRoot, "<dataRoot>") })
    await b.evaluate("document.activeElement?.blur(); window.focus(); true")
    await b.key("Tab")
    ctx.check("keyboard-reaches-skip-link-first", (await b.evaluate("document.activeElement?.textContent")) === "Skip to the ledger", null)
    ctx.check("sections-closed-on-the-first-screen", (await b.evaluate("[...document.querySelectorAll('details')].filter((d) => d.open).length")) === 0, null)
    await sweep(ctx, b, "first", dir, shots)
    ctx.check("first-screen-actions-distinct", (await viewActions(b)).duplicates.length === 0, await viewActions(b))

    ctx.check("load-view-ready", Boolean(await direction(b, "Load from profile")) && (await ledgerText(b)).includes("configs/tool/settings.json"), null)
    await sweep(ctx, b, "load", dir, shots)
    const opened = await clickStarting(b, "Approve ")
    const focused = await confirming(b)
    ctx.check("consent-names-the-preview", /^Approve [0-9a-f]{8}$/.test(opened ?? "") && Boolean(focused) && /Load 1 step onto this machine\?/.test(await text(b)), { opened })
    shots.push({ view: "load-confirm", width: 1280, ...(await b.capture(path.join(dir, "load-confirm-1280.jpg"))) })
    await clickButton(b, "Load 1 step")
    const done = await b.waitFor("document.querySelector('.receipt')?.innerText.includes('Loaded') && document.querySelector('#ledger').innerText.includes('Nothing to load')", 30_000)
    const settings = readFileSync(path.join(s.home, ".tool", "settings.json"), "utf8")
    ctx.check("load-applied-through-window", Boolean(done) && JSON.parse(settings).cache === path.join(s.home, ".tool", "cache").replaceAll("\\", "/"), { settings: settings.replaceAll(s.home.replaceAll("\\", "/"), "<home>") })
    shots.push({ view: "load-done", width: 1280, ...(await b.capture(path.join(dir, "load-done-1280.jpg"))) })

    const after = await cli(ctx, s, "load")
    ctx.check("cli-agrees-after-window-load", after.exit === 0 && after.json?.plan?.actions?.length === 0, { exit: after.exit })

    writeFileSync(path.join(s.home, ".tool", "settings.json"), JSON.stringify({ ...JSON.parse(settings), theme: "dark" }))
    await clickButton(b, "Read again")
    ctx.check("save-view-ready", Boolean(await direction(b, "Save to profile")) && Boolean(await b.waitFor("document.querySelector('#ledger').innerText.includes('configs/tool/settings.json')")), null)
    await sweep(ctx, b, "save", dir, shots)
    await clickStarting(b, "Approve ")
    await confirming(b)
    await clickButton(b, "Save 1 change")
    const saved = await b.waitFor("document.querySelector('.receipt')?.innerText.includes('Saved')", 30_000)
    const profileFile = readFileSync(path.join(s.dataRoot, "configs", "tool", "settings.json"), "utf8")
    ctx.check("save-applied-through-window", Boolean(saved) && profileFile.includes('"theme":"dark"') && !profileFile.includes(s.home.replaceAll("\\", "/")), { profileFile })

    await openSection(b, "history")
    ctx.check("history-lists-the-load", Boolean(await b.waitFor("document.querySelectorAll('#history tbody tr').length >= 1")), { rows: await b.evaluate("document.querySelectorAll('#history tbody tr').length") })
    ctx.check("tags-read-states-the-engine-refusal", (await b.evaluate("document.querySelector('#history').innerText")).includes("is not the top of a git repository"), null)
    shots.push({ view: "history", width: 1280, ...(await b.capture(path.join(dir, "history-1280.jpg"))) })
    ctx.check("profiles-view-ready", Boolean(await openSection(b, "following")) && (await badge(b, "following")) === "Not adopted", { badge: await badge(b, "following") })
    await clickButton(b, "Review adopting " + PROFILE_ID)
    await b.waitFor("[...document.querySelectorAll('#following button')].some((x) => x.textContent.startsWith('Adopt " + PROFILE_ID + " '))")
    await clickStarting(b, "Adopt " + PROFILE_ID + " ")
    await confirming(b)
    await clickButton(b, "Adopt " + PROFILE_ID)
    const adopted = await b.waitFor("document.querySelector('#following .badge.state')?.textContent === 'Following, up to date'", 30_000)
    const cliAdopted = await cli(ctx, s, "follow", "--profile", PROFILE_ID)
    ctx.check("adopted-through-window", Boolean(adopted) && cliAdopted.exit === 0 && cliAdopted.json?.follow?.status === "current", { exit: cliAdopted.exit, follow: cliAdopted.json?.follow?.status, badge: await badge(b, "following") })
    await publishProfile(s.catalogRoot, ["network", "elevate"])
    await b.waitFor("[...document.querySelectorAll('#following button')].some((x) => x.textContent === 'Read the catalog again' && !x.disabled)")
    await clickButton(b, "Read the catalog again")
    ctx.check("update-shown", Boolean(await b.waitFor("document.querySelector('#following .badge.state')?.textContent === 'Update available'")), { badge: await badge(b, "following") })
    await clickButton(b, "Check " + PROFILE_ID + " for an update")
    const asks = await b.waitFor("document.querySelector('#following').innerText.includes('asks for elevate') && [...document.querySelectorAll('#following button')].some((x) => x.textContent.startsWith('Update " + PROFILE_ID + " '))")
    ctx.check("update-asks-for-new-permission", Boolean(asks), null)
    shots.push({ view: "profiles-update", width: 1280, ...(await b.capture(path.join(dir, "profiles-update-1280.jpg"))) })
    await clickStarting(b, "Update " + PROFILE_ID + " ")
    await confirming(b)
    await clickButton(b, "Update " + PROFILE_ID)
    const updated = await b.waitFor("document.querySelector('#following .badge.state')?.textContent === 'Following, up to date'", 30_000)
    const cliUpdated = await cli(ctx, s, "follow", "--profile", PROFILE_ID)
    ctx.check("update-approved-through-window", Boolean(updated) && cliUpdated.json?.follow?.status === "current", { follow: cliUpdated.json?.follow?.status, badge: await badge(b, "following") })
    await clickButton(b, "Stop following " + PROFILE_ID)
    await confirming(b)
    await clickButton(b, "Stop following")
    const stopped = await b.waitFor("document.querySelector('#following .badge.state')?.textContent === 'Adopted, not following'")
    const cliStopped = await cli(ctx, s, "follow", "--profile", PROFILE_ID)
    ctx.check("stop-following-through-window", Boolean(stopped) && cliStopped.json?.follow?.status === "stopped", { follow: cliStopped.json?.follow?.status })

    const drafted = await cli(ctx, s, "contribute", "--adapter", "git", "--os", "linux", "--operation", "uninstall", "--kind", "gap", "--summary", "uninstall has no route")
    const draftId = drafted.json?.draft?.id
    ctx.check("contributions-view-ready", drafted.exit === 0 && Boolean(draftId) && Boolean(await openSection(b, "upkeep")) && Boolean(await b.waitFor("document.querySelector('#upkeep pre.lines')?.textContent.includes('uninstall has no route')")), { exit: drafted.exit, id: draftId })
    ctx.check("send-waits-for-consent", Boolean(await b.evaluate("[...document.querySelectorAll('#upkeep button')].some((x) => /^Send [0-9a-f]{8}$/.test(x.textContent))")), null)
    ctx.check("recommended-view-ready", !(await b.evaluate("document.querySelector('#upkeep').innerText")).includes("could not be read"), null)
    await openSection(b, "this-machine")
    await openSection(b, "machines")
    ctx.check("open-sections-actions-distinct", (await viewActions(b)).duplicates.length === 0, await viewActions(b))
    await sweep(ctx, b, "sections", dir, shots)
    await clickStarting(b, "Withdraw ")
    await confirming(b)
    await clickButton(b, "Withdraw the draft")
    const withdrawn = await b.waitFor("document.querySelector('#upkeep .badge.state')?.textContent === 'Withdrawn'")
    const again = await cli(ctx, s, "contribute", "--adapter", "git", "--os", "linux", "--operation", "uninstall", "--kind", "gap", "--summary", "uninstall has no route")
    ctx.check("withdrawn-through-window-stays-withdrawn", Boolean(withdrawn) && again.exit === 4, { exit: again.exit })

    await b.reload()
    const reloaded = await ready(b)
    const kept = await b.evaluate("({ href: location.href, lone: Boolean(document.querySelector('main.lone')), local: localStorage.length, cookie: document.cookie })")
    ctx.check("reload-keeps-the-session", Boolean(reloaded) && !kept.lone && kept.href === srv.origin + "/" && kept.local === 0 && kept.cookie === "", { ...kept, href: kept.href.replace(srv.secret, "<secret>") })
    ctx.check("no-page-errors-or-policy-violations", b.events.length === 0, b.events.slice(0, 5).map((e) => e.params?.entry?.text ?? e.params?.exceptionDetails?.text ?? e.method))
    ctx.check("captures-recorded", shots.length >= WIDTHS.length * 3, { dir: ctx.params.shots ? dir : "<temp>", shots: shots.map((x) => ({ view: x.view, width: x.width, image: [x.width === undefined ? null : x.width, x.height], bytes: x.bytes, file: path.basename(x.file) })) })
  })
}

export async function failure(ctx) {
  const s = setup(ctx, { tools: [{ id: MISSING, version: "9.9.9" }], bare: true })
  await withUi(ctx, s, async (srv, b) => {
    const drafted = await cli(ctx, s, "contribute", "--adapter", "git", "--os", "linux", "--operation", "uninstall", "--kind", "gap", "--summary", "uninstall has no route")
    const staleSend = await send(srv.port, { method: "POST", path: "/api/contribute/send", body: JSON.stringify({ id: drafted.json?.draft?.id, digest: "0".repeat(64) }), headers: { ...auth(srv), "Content-Type": "application/json", Origin: srv.origin } })
    const list = await send(srv.port, { path: "/api/contributions", headers: auth(srv) })
    ctx.check("stale-send-refused-and-unsent", staleSend.status === 409 && list.json?.drafts?.[0]?.state === "pending", { status: staleSend.status, state: list.json?.drafts?.[0]?.state })
    const before = s.trees()
    const plan = await send(srv.port, { path: "/api/load/plan", headers: auth(srv) })
    const digest = plan.json?.plan?.digest
    ctx.check("plan-read", plan.status === 200 && /^[0-9a-f]{64}$/.test(digest ?? ""), { status: plan.status })
    const cliPlan = await cli(ctx, s, "load")
    ctx.check("cli-and-window-share-the-plan", cliPlan.exit === 3 && cliPlan.json?.plan?.digest === digest, { exit: cliPlan.exit })
    const hostile = await change(srv, "/api/load/apply", digest, "http://evil.example")
    ctx.check("hostile-origin-refused", hostile.status === 403, { status: hostile.status })
    ctx.check("hostile-origin-applied", hostile.status === 200, { status: hostile.status })
    const stale = await change(srv, "/api/load/apply", "0".repeat(64))
    ctx.check("stale-plan-returns-current", stale.status === 409 && stale.json?.plan?.digest === digest, { status: stale.status })
    ctx.check("stale-plan-applied", stale.status === 200, { status: stale.status })

    await b.viewport(1280, 1000)
    await b.goto(srv.url)
    await ready(b)
    await openSection(b, "this-machine")
    const here = await b.evaluate("(() => { const row = [...document.querySelectorAll('#this-machine tbody tr')].find((r) => r.querySelector('th')?.textContent === " + q(MISSING) + "); return row ? row.querySelector('.state')?.textContent : null })()")
    ctx.check("missing-tool-named", here === "not installed", { here })
    ctx.check("missing-tool-shown-as-runs", String(here).startsWith("runs"), { here })

    await direction(b, "Load from profile")
    const opened = await clickStarting(b, "Approve ")
    await confirming(b)
    await clickButton(b, "Cancel")
    const back = await b.waitFor("document.activeElement?.textContent?.startsWith('Approve ')", 5000)
    ctx.check("cancel-returns-to-the-action", Boolean(opened) && Boolean(back), { opened })
    const applied = logLines(s).filter((l) => l.route === "/api/load/apply" && l.status === 200)
    ctx.check("cancelled-action-applied", s.trees() !== before || applied.length > 0, { applies: applied.length })
    ctx.check("nothing-changed", s.trees() === before, null)
    ctx.expectFail(["hostile-origin-applied", "stale-plan-applied", "missing-tool-shown-as-runs", "cancelled-action-applied"])
  })
}
