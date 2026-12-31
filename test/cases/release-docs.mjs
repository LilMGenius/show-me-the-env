// Plan task 42: the product's public text claims only what was run and measured. happy reads
// README.md and references/*.md and requires that every speed or timing claim sits beside the
// measurement it came from (a packaging/*-decision.json), that no endorsement is claimed, that every
// privacy claim names the case or test proving it, that every link opens for a stranger: a file in this
// repository or a public https page, never another GitHub repository, which may be private (so a clean
// runner needs no private checkout, Arcadea f83c2bc), that the platform rows say Windows
// and Linux verified and macOS unverified with its reason, that the milestones are gates without
// forecast numbers or star counts, that the five adoption counts stay apart, and that
// references/support.md is what scripts/support-doc.mjs renders. It then follows the README
// quickstart in an empty home (the package bin, or a release candidate's binary with --param
// rc=<folder>), and checks the README capture against the running window. The capture is the first
// screen of agenv ui on the invented profile test/fixtures/readme-profile.json describes: Load chosen,
// three files to apply, the profile's scopes with one refused, the Load plan with its digest and the
// approval under the ledger's last row, 1440 wide in light mode. Its recorded state is what the
// window shows on that profile, from the engine in this process and from agenv ui as a command, and
// the window shows the other Secrets state when configured (Arcadea PR #8). --param
// write-screenshot=1 retakes references/window.jpg and references/window.json first.
// failure injects an unmeasured speed claim, an endorsement and an unbacked privacy claim into a
// copy of the README and requires each to be caught. live follows the quickstart on a clean guest.
import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { openJournal } from "../../src/journal.mjs"
import { createEngine } from "../../src/ui/engine.mjs"
import { startUiServer } from "../../src/ui/server.mjs"
import { ROOT } from "../helpers/harness.mjs"
import { findBrowser, launchBrowser } from "../helpers/browser.mjs"
import { ready, startUi } from "./desktop-ui.mjs"

export const name = "release-docs"
export const tier = "F"

const BIN = path.join(ROOT, "bin", "agenv.mjs")
const SHOT = path.join(ROOT, "references", "window.jpg")
const SHOT_META = path.join(ROOT, "references", "window.json")
const EXAMPLE = "test/fixtures/readme-profile.json"
const VIEW = { name: "Load from profile", width: 1440, height: 900, colorScheme: "light" }
// The engine reads the header's machine name from this computer; the capture shows this invented one.
const MACHINE = "sample-desk"
const DEFAULT_SECRETS = "not included"
const json = (t) => { try { return JSON.parse(t) } catch { return null } }
const sha = (f) => createHash("sha256").update(readFileSync(f)).digest("hex")

export function publicDocs() {
  const refs = readdirSync(path.join(ROOT, "references")).filter((f) => f.endsWith(".md")).map((f) => "references/" + f)
  return ["README.md", ...refs].map((rel) => ({ rel, text: readFileSync(path.join(ROOT, rel), "utf8") }))
}

// Paragraphs, list items and table rows outside fenced code, each with the file it came from.
function blocks(doc) {
  const out = []
  let cur = [], fence = false
  const flush = () => { if (cur.length) out.push(cur.join(" ")); cur = [] }
  for (const line of doc.text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { fence = !fence; flush(); continue }
    if (fence) continue
    if (!line.trim()) { flush(); continue }
    if (/^\s*!\[/.test(line)) { flush(); continue }
    if (/^\s*([-*]|\d+\.)\s|^\s*\|/.test(line)) { flush(); out.push(line); continue }
    cur.push(line)
  }
  flush()
  return out
}

const SPEED = /\b\d+(\.\d+)?\s?(ms|s|sec|seconds?|minutes?|min)\b|\b(faster|fastest|fast|instant(ly)?|quick(ly|er)?|blazing|speedy|in seconds|lightning)\b/i
const ENDORSE = /\b(endorse[ds]?|endorsements?|recommended by|trusted by|loved by|backed by|used by (thousands|millions|teams|developers|companies|\d+)|official partner|in partnership with|certified by|as seen (on|in))\b/i
const PRIVACY = /\b(telemetry|privacy|never (sends?|uploads?|leaves?|shares?|collects?)|no data|leaves? (your|the) machine|stays? (local|on (your|the) machine)|sends? nothing|nothing (is )?sent|left out of|(secrets?|credentials?|tokens?)\b.{0,40}\b(never|not) (saved|sent|included|stored|shared))\b/i
const decisionLinked = (text) => [...text.matchAll(/\]\(((?:\.\.\/)?packaging\/[\w.-]+-decision\.json)\)/g)].some((m) => existsSync(path.join(ROOT, m[1].replace(/^\.\.\//, ""))))
const backedByCase = (text) => [...text.matchAll(/--case ([\w-]+)/g)].some((m) => existsSync(path.join(ROOT, "test", "cases", m[1] + ".mjs"))) || [...text.matchAll(/\b(test\/[\w./-]+\.test\.mjs)\b/g)].some((m) => existsSync(path.join(ROOT, m[1])))

// The claims each rule catches, per file and block; a block is backed as the rules above say.
export function scan(docs) {
  const found = { speed: [], endorsement: [], privacy: [] }
  for (const doc of docs) {
    const measuredFile = decisionLinked(doc.text.split(/\r?\n\r?\n/)[1] ?? "")
    for (const b of blocks(doc)) {
      if (SPEED.test(b) && !measuredFile && !decisionLinked(b) && !/\]\((\.\.\/)?references\/architecture\.md\)/.test(b)) found.speed.push({ file: doc.rel, text: b.slice(0, 160) })
      if (ENDORSE.test(b)) found.endorsement.push({ file: doc.rel, text: b.slice(0, 160) })
      if (PRIVACY.test(b) && !backedByCase(b)) found.privacy.push({ file: doc.rel, text: b.slice(0, 160) })
    }
  }
  return found
}

function checkClaims(ctx, docs) {
  const f = scan(docs)
  ctx.check("speed-claims-measured", f.speed.length === 0, f.speed)
  ctx.check("no-endorsement-claims", f.endorsement.length === 0, f.endorsement)
  ctx.check("privacy-claims-backed", f.privacy.length === 0, f.privacy)
}

// The links a stranger could not open, each with why.
export function strayLinks(docs, authorUrl) {
  const bad = []
  for (const d of docs) for (const m of d.text.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = m[1].split("#")[0]
    if (!target || target === authorUrl) continue
    if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(target)) {
      const url = URL.canParse(target) ? new URL(target) : null
      if (url?.protocol !== "https:") bad.push({ file: d.rel, link: m[1], why: "not a public https page" })
      else if (/(^|\.)(github\.com|githubusercontent\.com)$/i.test(url.hostname)) bad.push({ file: d.rel, link: m[1], why: "a GitHub address, where a repository may be private; link this repository's own files by path" })
    } else {
      const abs = path.resolve(ROOT, path.dirname(d.rel), target)
      if (!abs.startsWith(ROOT + path.sep) || !existsSync(abs)) bad.push({ file: d.rel, link: m[1], why: "missing or outside the repository" })
    }
  }
  return bad
}

function checkStructure(ctx, docs) {
  const readme = docs.find((d) => d.rel === "README.md").text
  const author = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).author
  const authorUrl = typeof author === "string" ? author.match(/\((https?:\/\/[^)]+)\)$/)?.[1] : author?.url
  const bad = strayLinks(docs, authorUrl)
  ctx.check("links-open-for-a-stranger", bad.length === 0, bad)
  const { MACOS_REASON } = SUPPORT
  const row = (p) => readme.split(/\r?\n/).find((l) => l.startsWith("| " + p)) ?? ""
  ctx.check("platform-rows-honest", /\| verified/.test(row("Windows")) && /\| verified/.test(row("Linux")) && /\| unverified/.test(row("macOS")) && row("macOS").includes("Apple hardware") && readFileSync(path.join(ROOT, "references", "support.md"), "utf8").includes(MACOS_REASON), { windows: row("Windows"), linux: row("Linux"), macos: row("macOS") })
  // The milestones and the adoption counts live in the roadmap the README links.
  const roadmap = readFileSync(path.join(ROOT, "docs", "ROADMAP.md"), "utf8")
  const ladder = (roadmap.split(/^## Milestones\s*$/m)[1] ?? "").split(/^## /m)[0]
  const rows = ["v0.1", "v0.2", "v0.3", "v0.5", "v1.0", "Sustained"].filter((m) => new RegExp("^\\| " + m.replace(".", "\\.") + " \\|", "m").test(ladder))
  const stripped = ladder.replace(/\bv?\d+\.\d+\b/g, "")
  ctx.check("milestones-are-gates", rows.length === 6 && !/\d/.test(stripped) && !/\bstars?\b/i.test(ladder), { rows, digits: stripped.match(/\S*\d\S*/g) ?? [] })
  ctx.check("adoption-counts-kept-apart", /profile views, adoption attempts, working installs, repeat use and contributions/.test(roadmap) && /never added together/.test(roadmap), null)
  const have = readFileSync(path.join(ROOT, "references", "support.md"), "utf8")
  ctx.check("support-page-rendered-from-cells", have === SUPPORT.render(), { file: "references/support.md" })
}

let SUPPORT = null

// The README quickstart's command lines, with ~ and <digest> left for the runner to fill.
export function quickstart(readme) {
  const sec = (readme.split(/^## Quickstart\s*$/m)[1] ?? "").split(/^## /m)[0]
  return [...sec.matchAll(/^```sh\r?\n([\s\S]*?)^```/gm)].flatMap(([, block]) =>
    block.split(/\r?\n/).map((l) => l.replace(/\s+#.*$/, "").trim()).filter((l) => l.startsWith("agenv ")).map((l) => l.split(/\s+/).slice(1)))
}

// Runs the quickstart through run(args) -> { exit, json } and ui(args) -> { url }, filling the digest.
// The README's steps from the first load on happen "on the other machine": otherMachine() moves to a
// second home holding a copy of the profile folder and returns that home.
async function followQuickstart(ctx, steps, { run, ui, home, otherMachine }) {
  let previous = null
  let catalogEntries = []
  for (const [i, raw] of steps.entries()) {
    if (raw[0] === "load" && otherMachine && !followQuickstart.moved) { home = await otherMachine(); followQuickstart.moved = true }
    const args = raw.map((a) => a.replace(/^~(?=\/|$)/, home))
    const id = "quickstart-" + (i + 1) + "-" + args.slice(0, 1).join("") + (args.includes("--approve") ? "-approve" : "")
    // An approved adoption installs its creator's tools through this computer's own package managers, which a temp home does not contain.
    if (args[0] === "follow" || (args[0] === "adopt" && args.includes("--approve"))) { ctx.notRun(id, "it would install the published environment on this computer; journey-adopt-published adopts and follows it with stand-in installers"); continue }
    if (args[0] === "ui") { const u = await ui(args); u === null ? null : ctx.check(id, Boolean(u?.url), u); continue }
    if (args.includes("<digest>")) {
      const digest = previous?.json?.plan?.digest ?? previous?.json?.preview?.digest
      if (previous?.exit === 0) { ctx.notRun(id, "the step before had nothing to approve (exit 0, " + (previous.json?.status ?? "") + ")"); previous = null; continue }
      args[args.indexOf("<digest>")] = digest ?? "missing"
      const r = await run(args)
      ctx.check(id, r.exit === 0, { exit: r.exit, status: r.json?.status, results: r.json?.results?.map((x) => ({ id: x.actionId?.slice(0, 12), operation: x.operation, status: x.status, summary: x.summary ?? x.evidence?.[0]?.summary })), error: r.json?.error })
      previous = r
      continue
    }
    const r = await run(args)
    if (args[0] === "catalog") catalogEntries = r.json?.entries ?? []
    const entry = args[0] === "adopt" && catalogEntries.find((item) => item.id === args[args.indexOf("--profile") + 1])
    const digest = r.json?.plan?.digest ?? r.json?.preview?.digest
    const expected = entry && !entry.runsHere
      ? r.exit === 5 && r.json?.error === "unsupported-platform" && digest === undefined
      : r.exit === 0 || (r.exit === 3 && typeof digest === "string")
    ctx.check(id, expected, { exit: r.exit, status: r.json?.status, error: r.json?.error, problems: r.json?.problems, actions: r.json?.plan?.actions?.map((a) => (a.action?.operation ?? a.operation) + " " + (a.action?.adapterId ?? a.adapterId ?? a.action?.id ?? "")) })
    previous = r
  }
}

// The person's machine before the quickstart: Codex and one Codex settings file, which init --select
// codex records. The other machine has Codex too, the same profile folder and no settings file, so the
// quickstart moves settings; installing a missing tool is journey-load's and the adapters' cases.
// Codex itself is a stand-in laid out as npm installs it (a shim beside node_modules/@openai/codex)
// that only answers --version with the version agenv pins, since neither runner nor guest carries it.
const SETTINGS = ["model = \"sample\"", ""].join("\n")
const CODEX_VERSION = "0.166.0"
function codexStandIn(root) {
  const pkg = path.join(root, "node_modules", "@openai", "codex", "bin")
  mkdirSync(pkg, { recursive: true })
  if (process.platform === "win32") {
    writeFileSync(path.join(pkg, "codex.js"), "console.log(\"codex-cli " + CODEX_VERSION + "\")\n")
    writeFileSync(path.join(root, "codex.cmd"), "@ECHO off\r\nnode \"%~dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n")
  } else {
    writeFileSync(path.join(pkg, "codex"), "#!/bin/sh\necho codex-cli " + CODEX_VERSION + "\n", { mode: 0o755 })
    symlinkSync(path.join(pkg, "codex"), path.join(root, "codex"))
  }
  return root
}
function hostRunner(ctx) {
  const rc = ctx.params.rc && path.resolve(ctx.params.rc)
  const exe = rc ? path.join(rc, process.platform === "win32" ? "win-x64" : "linux-x64", process.platform === "win32" ? "agenv.exe" : "agenv") : process.execPath
  const pre = rc ? [] : [BIN]
  let env = ctx.env()
  for (const k of Object.keys(env)) if (/^AGENV_/.test(k)) delete env[k]
  const stubDir = codexStandIn(path.join(ctx.tmp("codex-stand-in"), "npm"))
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH"
  env[pathKey] = stubDir + path.delimiter + env[pathKey]
  mkdirSync(path.join(ctx.home, ".codex"), { recursive: true })
  writeFileSync(path.join(ctx.home, ".codex", "config.toml"), SETTINGS)
  const otherMachine = async () => {
    const home2 = ctx.tmp("other-machine")
    cpSync(path.join(ctx.home, "my-env"), path.join(home2, "my-env"), { recursive: true })
    env = { ...env, HOME: home2, USERPROFILE: home2, APPDATA: path.join(home2, "AppData", "Roaming"), LOCALAPPDATA: path.join(home2, "AppData", "Local"), XDG_CONFIG_HOME: path.join(home2, ".config"), XDG_DATA_HOME: path.join(home2, ".local", "share"), XDG_CACHE_HOME: path.join(home2, ".cache") }
    otherHome = home2
    return home2
  }
  let otherHome = null
  const run = async (args) => { const r = await ctx.run(exe, [...pre, ...args, "--json"], { env, expectExit: "any", timeoutMs: 300_000 }); return { exit: r.record.exit, json: json(r.stdout.toString("utf8")) } }
  const ui = (args) => new Promise((resolve) => {
    const child = spawn(exe, [...pre, ...args, "--no-open"], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    let out = ""
    const done = (v) => { clearTimeout(timer); if (process.platform === "win32") spawnSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); else child.kill("SIGTERM"); resolve(v) }
    child.stdout.on("data", (b) => { out += b; const m = out.match(/running at (http:\/\/127\.0\.0\.1:\d+)\//); if (m) done({ url: m[1] }) })
    child.stderr.on("data", (b) => { out += b })
    const timer = setTimeout(() => done({ url: null, out: out.slice(-300) }), 30_000)
  })
  return { run, ui, home: ctx.home, otherMachine, restored: () => (otherHome ? readFileSync(path.join(otherHome, ".codex", "config.toml"), "utf8") : null), runner: rc ? "candidate " + exe : "bin/agenv.mjs" }
}

// A home, a state folder and the committed example profile written out under one folder, so nothing
// the window reads or writes is a tracked file or this computer's home.
function exampleWorld(ctx, base) {
  const home = path.join(base, "home"), dataRoot = path.join(base, "profile"), stateRoot = path.join(base, "state")
  mkdirSync(home, { recursive: true })
  for (const [rel, body] of Object.entries(JSON.parse(readFileSync(path.join(ROOT, EXAMPLE), "utf8")).files)) {
    mkdirSync(path.dirname(path.join(dataRoot, rel)), { recursive: true })
    writeFileSync(path.join(dataRoot, rel), JSON.stringify(body) + "\n")
  }
  const env = { ...ctx.env(), HOME: home, USERPROFILE: home, AGENV_STATE_ROOT: stateRoot }
  for (const k of Object.keys(env)) if (/^AGENV_(DATA|CATALOG|INSTALL)_ROOT$/.test(k)) delete env[k]
  return { base, home, dataRoot, stateRoot, env }
}

// agenv ui's engine and server in this process, started as src/ui/command.mjs starts them, so the one
// fact the header takes from this computer, its name, is replaced here and by no product setting.
async function serveExample(w) {
  const m = { home: w.home, stateRoot: w.stateRoot, installRoot: path.join(w.base, "tools"), platform: process.platform, arch: process.arch, env: w.env, journal: () => openJournal({ stateRoot: w.stateRoot, home: w.home }) }
  const engine = createEngine({ "data-root": w.dataRoot, "state-root": w.stateRoot }, m)
  const session = engine.session
  engine.session = async () => { const s = await session(); return { ...s, session: { ...s.session, machine: MACHINE } } }
  const server = await startUiServer({ engine, distDir: path.join(ROOT, "ui", "dist"), logDir: path.join(w.stateRoot, "logs", "ui") })
  return { url: server.url, stop: () => server.close(), digest: async () => (await engine.loadPlan())?.plan?.digest ?? null }
}

// The first screen has loaded when the scopes, the plan's digest and its approval are drawn, doctor
// has answered, and the fonts and images are in.
const DRAWN = `document.querySelectorAll('#ledger input[type=radio][name=scope]').length > 1
  && document.querySelector('#ledger .approve button') && document.querySelector('.plan .digest b')
  && !document.querySelector('#ledger .read-line').textContent.includes('reading this machine')
  && document.fonts.status === 'loaded' && [...document.images].every((image) => image.complete)`
const SHOWN = `(() => {
  const text = (el) => el?.innerText.trim() ?? null
  const fact = (name) => text([...document.querySelectorAll('.facts dt')].find((l) => l.textContent === name)?.nextElementSibling)
  const ledger = document.querySelector('#ledger')
  const rows = [...ledger.querySelectorAll('table.rows tbody tr:not(.group)')]
  const button = ledger.querySelector('.approve button')
  const digest = text(document.querySelector('.plan .digest b'))
  return {
    machine: fact('Machine'),
    digest,
    secrets: fact('Secrets'),
    direction: ledger.querySelector('[aria-pressed=true]')?.firstChild.textContent ?? null,
    summary: text(ledger.querySelector('.fade > p.sub')),
    rows: rows.map((r) => text(r.querySelector('.res')) + ': ' + text(r.querySelector('.pl'))).sort(),
    scopes: [...ledger.querySelectorAll('input[type=radio][name=scope]')].map((i) => ({ name: text(i.labels[0]), checked: i.checked, refused: i.disabled })),
    plan: { title: text(document.querySelector('.plan h2')), state: text(document.querySelector('.plan .badge.state')), covers: [...document.querySelectorAll('.plan p')].map(text).find((t) => t.startsWith('This digest covers')) ?? null },
    approval: { namesThePlanDigest: Boolean(digest) && text(button) === 'Approve ' + digest, underTheLastRow: rows.length > 0 && button.getBoundingClientRect().top >= rows.at(-1).getBoundingClientRect().bottom },
    sectionsOpen: document.querySelectorAll('details[open]').length,
  }
})()`
// What a capture records and a later window must show again: everything read above but the machine
// name and the digest, which follow the computer and the folders a run uses.
const stateOf = (shown) => { if (!shown) return null; const { machine, digest, ...state } = shown; return state }
const same = (a, b) => Boolean(a) && JSON.stringify(a) === JSON.stringify(b)

// Reads the first screen; with shot, also keeps a picture of the whole page at the view's width.
async function readWindow(ctx, exe, url, shot = null) {
  let b = null
  try {
    b = await launchBrowser(ctx, exe)
    await b.viewport(VIEW.width, VIEW.height)
    await b.colorScheme(VIEW.colorScheme)
    await b.goto(url)
    if (!await ready(b) || !await b.waitFor(DRAWN, 60_000)) return null
    const shown = await b.evaluate(SHOWN)
    if (!shot) return { shown, image: null }
    // A page taller than the viewport draws a scrollbar that narrows it, so the picture is taken with
    // the viewport as tall as the page.
    await b.viewport(VIEW.width, Math.max(VIEW.height, await b.evaluate("document.documentElement.scrollHeight")))
    await b.evaluate("document.activeElement?.blur(); true")
    await new Promise((r) => setTimeout(r, 150))
    const image = await b.capture(shot)
    return { shown, image: [image.width, image.height] }
  } finally { b?.close() }
}

// The capture's recorded state against the running window, default and with secrets included.
async function checkScreenshot(ctx) {
  const exe = findBrowser()
  if (!exe) return ctx.inconclusive("no Chrome or Edge on this machine to read the window")
  const capture = Boolean(ctx.params["write-screenshot"])
  let neutral = null
  // agenv ui as a person starts it, on its own copy of the example profile.
  const command = async (extra) => {
    const srv = await startUi(ctx, exampleWorld(ctx, ctx.tmp("agenv-ui")), extra)
    if (!srv) return null
    try { return (await readWindow(ctx, exe, srv.url))?.shown ?? null } finally { await srv.stop() }
  }
  try {
    let base = ctx.tmp("readme-window")
    if (capture) {
      // The header shows the profile and state folders, so the captured ones stand outside any home.
      const drive = process.platform === "win32" ? (process.env.SystemDrive ?? "C:") + "\\" : os.tmpdir()
      base = path.join(drive, "agenv-sample")
      mkdirSync(base) // Refuse to reuse or remove a directory this run did not create.
      neutral = base
    }
    const w = exampleWorld(ctx, base)
    const started = performance.now()
    const srv = await serveExample(w)
    let read = null
    try { read = await readWindow(ctx, exe, srv.url, capture ? SHOT : null) } finally { await srv.stop() }
    const wallMs = Math.round(performance.now() - started)
    const shown = read?.shown ?? null
    const planned = await srv.digest()
    if (capture && shown) {
      writeFileSync(SHOT_META, JSON.stringify({ sha256: sha(SHOT), view: VIEW.name, width: VIEW.width, colorScheme: VIEW.colorScheme, image: read.image, wallMs, producedBy: "node scripts/qa.mjs --case release-docs --variant happy --param write-screenshot=1", profile: EXAMPLE, machine: MACHINE, digest: shown.digest, state: stateOf(shown) }, null, 2) + "\n")
    }
    const meta = existsSync(SHOT_META) ? json(readFileSync(SHOT_META, "utf8")) : null
    const readme = readFileSync(path.join(ROOT, "README.md"), "utf8")
    ctx.check("readme-capture-is-recorded", Boolean(meta) && existsSync(SHOT) && sha(SHOT) === meta.sha256 && meta.view === VIEW.name && meta.width === VIEW.width && meta.colorScheme === VIEW.colorScheme && readme.includes("](references/window.jpg)") && readme.includes("](references/readme-runs.md#window)"), { sha256: meta?.sha256, view: meta?.view, width: meta?.width, colorScheme: meta?.colorScheme, wallMs: meta?.wallMs, producedBy: meta?.producedBy })
    // README and the run record state the capture's wall time; a retake measures a new one, so the
    // sentence is checked by the next run that leaves the capture as it is.
    const stated = Number(meta?.wallMs).toLocaleString("en-US") + " milliseconds"
    if (capture) ctx.notRun("capture-time-is-the-recorded-one", "this run retook the capture; README.md and references/readme-runs.md must now say " + stated)
    else ctx.check("capture-time-is-the-recorded-one", readme.includes(stated) && readFileSync(path.join(ROOT, "references", "readme-runs.md"), "utf8").includes(stated), { recorded: stated })
    const plain = await command([])
    ctx.check("capture-state-matches-running-window", same(meta?.state, stateOf(shown)) && same(meta?.state, stateOf(plain)) && shown.machine === MACHINE + " (this one)" && shown.approval.namesThePlanDigest && shown.approval.underTheLastRow && planned?.slice(0, 8) === shown.digest, { recorded: meta?.state ?? null, shown: stateOf(shown), agenvUi: stateOf(plain), machine: shown?.machine ?? null, digest: shown?.digest ?? null, engineDigest: planned?.slice(0, 8) ?? null })
    const included = await command(["--include-secrets"])
    ctx.check("window-follows-configured-state", meta?.state?.secrets === DEFAULT_SECRETS && plain?.secrets === DEFAULT_SECRETS && included?.secrets === "included in save and load", { recorded: meta?.state?.secrets ?? null, default: plain?.secrets ?? null, included: included?.secrets ?? null })
  } finally {
    if (neutral) rmSync(neutral, { recursive: true, force: true })
  }
}

async function loadSupport() { SUPPORT = await import("../../scripts/support-doc.mjs") }

export async function happy(ctx) {
  await loadSupport()
  await checkScreenshot(ctx)
  const docs = publicDocs()
  checkClaims(ctx, docs)
  checkStructure(ctx, docs)
  const steps = quickstart(docs[0].text)
  ctx.check("quickstart-found", steps.length >= 7, { steps: steps.map((s) => s.join(" ")) })
  const h = hostRunner(ctx)
  followQuickstart.moved = false
  await followQuickstart(ctx, steps, h)
  ctx.check("quickstart-restored-the-setting-on-the-other-machine", h.restored() === SETTINGS, { restored: h.restored() })
}

export async function failure(ctx) {
  ctx.expectFail(["no-endorsement-claims", "privacy-claims-backed", "speed-claims-measured"])
  // The public files as git tracks them, so the scan reads what a clone would hold.
  const tracked = await ctx.run("git", ["-C", ROOT, "ls-files", "--", "README.md", "references/*.md"])
  const files = tracked.stdout.toString().split(/\r?\n/).filter(Boolean)
  const docs = files.map((rel) => ({ rel, text: readFileSync(path.join(ROOT, rel), "utf8") }))
  ctx.check("public-docs-found", files.includes("README.md"), { files })
  const readme = docs.find((d) => d.rel === "README.md") ?? { rel: "README.md", text: "" }
  readme.text += "\n\nagenv restores a whole machine in under 2 seconds, faster than any other tool.\n\nTrusted by thousands of developers and endorsed by the teams behind the agents it installs.\n\nagenv never sends your data anywhere.\n"
  checkClaims(ctx, docs)
}

export async function live(ctx, target) {
  const { onGuest } = await import("../helpers/journey.mjs")
  const g = await onGuest(ctx, target)
  if (!g) return
  const steps = quickstart(readFileSync(path.join(ROOT, "README.md"), "utf8"))
  const run = async (args) => { const r = await g.agenv(args); return { exit: r.exit, json: r.json } }
  const ui = async () => { ctx.notRun("quickstart-ui", "journey-load runs agenv ui from the installed binary on the same guest and fetches its page"); return null }
  const settings = g.join(g.home, ".codex", "config.toml")
  await g.write(settings, SETTINGS)
  if (g.win) return ctx.inconclusive("release-docs live runs the quickstart on the Linux guest; the Windows guest runs it through the journey cases")
  const pkg = "/usr/local/lib/node_modules/@openai/codex/bin"
  const placed = await g.run(["/bin/sh", "-c", "sudo -n mkdir -p " + pkg + " && printf '#!/bin/sh\\necho codex-cli " + CODEX_VERSION + "\\n' | sudo -n tee " + pkg + "/codex >/dev/null && sudo -n chmod 0755 " + pkg + "/codex && sudo -n ln -sf " + pkg + "/codex /usr/local/bin/codex"])
  ctx.check("codex-stand-in-placed", placed.exit === 0, { at: "/usr/local/bin/codex -> " + pkg + "/codex" })
  // One guest stands for both machines: before the first load the setting is removed, as on a machine that never had it.
  const otherMachine = async () => { await g.write(settings, ""); await (g.win ? g.ps("Remove-Item -LiteralPath '" + settings + "'") : g.sh("rm -f '" + settings + "'")); return g.home.replaceAll("\\", "/") }
  followQuickstart.moved = false
  await followQuickstart(ctx, steps, { run, ui, home: g.home.replaceAll("\\", "/"), otherMachine })
  ctx.check("quickstart-restored-the-setting-on-the-guest", (await g.read(settings)) === SETTINGS, null)
  await g.capture("after")
  const { finish } = await import("../helpers/journey.mjs")
  finish(ctx, g)
}

