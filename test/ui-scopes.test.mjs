// Scopes picked from a list (founder ruling of 2026-12-11, ruling 5): the Load direction lists every
// scopes/*.json of the profile, each checked as agenv load --scope checks it, beside Whole profile,
// one checked at a time since load --scope takes one name. A scope that fails its check shows the
// engine's sentence and cannot be checked; checking one reads the plan agenv load --scope <name>
// previews, to the digest. The engine is the real one over an invented profile and home, the CLI runs
// as a separate process over the same, and a real headless browser loads the committed ui/dist.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { openJournal } from "../src/journal.mjs"
import { createEngine } from "../src/ui/engine.mjs"
import { startUiServer } from "../src/ui/server.mjs"
import { findBrowser, launchBrowser } from "./helpers/browser.mjs"
import { ROOT } from "./helpers/harness.mjs"

const exe = findBrowser()
const skip = exe ? false : "no Chrome or Edge on this machine to drive the screen"
const BIN = path.join(ROOT, "bin", "agenv.mjs")
const put = (root, rel, text) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text) }

// An invented profile with two settings files and four files in scopes/: two scopes, one naming a file
// the profile does not hold, and a note that is no scope. The home holds neither file yet.
function world() {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "agenv-ui-scopes-")))
  const home = path.join(root, "home")
  const dataRoot = path.join(root, "profile")
  const stateRoot = path.join(root, "state")
  mkdirSync(home, { recursive: true })
  put(dataRoot, "manifest.json", JSON.stringify({ files: [{ repo: "configs/alpha/settings.json", live: "{HOME}/.alpha/settings.json" }, { repo: "configs/beta/config.toml", live: "{HOME}/.beta/config.toml" }], dirs: [], tools: [] }))
  put(dataRoot, "configs/alpha/settings.json", '{"theme":"dark"}\n')
  put(dataRoot, "configs/beta/config.toml", 'model = "sample"\n')
  put(dataRoot, "scopes/alpha.json", JSON.stringify({ $comment: "An invented scope: the alpha settings only.", files: ["configs/alpha/settings.json"] }))
  put(dataRoot, "scopes/beta.json", JSON.stringify({ files: ["configs/beta/config.toml"] }))
  put(dataRoot, "scopes/gone.json", JSON.stringify({ files: ["configs/gamma/missing.json"] }))
  put(dataRoot, "scopes/notes.txt", "an invented note beside the scopes\n")
  const env = { ...process.env, HOME: home, USERPROFILE: home, AGENV_STATE_ROOT: stateRoot }
  delete env.AGENV_DATA_ROOT
  const m = { home, stateRoot, installRoot: path.join(root, "tools"), platform: process.platform, arch: process.arch, env, journal: () => openJournal({ stateRoot, home }) }
  return { root, home, dataRoot, stateRoot, env, m }
}

// agenv load --json as a person runs it in a terminal: a preview's answer is on stdout, a refusal's on stderr.
function cli(w, ...args) {
  const r = spawnSync(process.execPath, [BIN, "load", "--data-root", w.dataRoot, ...args, "--json"], { env: w.env, encoding: "utf8", windowsHide: true, timeout: 120_000 })
  return { exit: r.status, json: JSON.parse(r.status === 2 ? r.stderr : r.stdout) }
}

// Each radio: its value, state, its label's text (the name a screen reader reads), what its row shows,
// and the description it points at.
const radios = (b) => b.evaluate("[...document.querySelectorAll('#ledger input[type=radio][name=scope]')].map((i) => ({ value: i.value, checked: i.checked, disabled: i.disabled, label: i.labels[0]?.innerText.trim() ?? '', row: i.closest('.pick')?.innerText.trim() ?? '', why: i.getAttribute('aria-describedby') ? document.getElementById(i.getAttribute('aria-describedby'))?.textContent.trim() ?? null : null }))")
const settled = (b) => b.waitFor("document.querySelector('#ledger') && document.querySelector('#ledger').getAttribute('aria-busy') !== 'true' && !document.querySelector('#ledger [role=status]')?.textContent.startsWith('Reading') && document.querySelector('.plan h2')?.textContent === 'Load plan'", 60_000)
const rowsShown = (b) => b.evaluate("[...document.querySelectorAll('#ledger table.rows td.res')].map((x) => x.textContent)")
const digestShown = async (b) => {
  await b.evaluate("(() => { const d = document.querySelector('#plan-details'); if (!d.open) d.querySelector('summary').click(); return true })()")
  return b.waitFor("document.querySelector('#plan-details .digest-full')?.textContent.replace(/\\s/g, '')")
}

test("the Load direction lists the profile's scopes and loads the one checked as agenv load --scope does", { skip }, async () => {
  const w = world()
  let server = null, b = null
  try {
    const engine = createEngine({ "data-root": w.dataRoot, "state-root": w.stateRoot }, w.m)
    const asked = []
    const plan = engine.loadPlan
    engine.loadPlan = (scope) => { asked.push(scope ?? null); return plan(scope) }
    server = await startUiServer({ engine, distDir: path.join(ROOT, "ui", "dist"), logDir: path.join(w.root, "logs") })
    b = await launchBrowser({ tmp: (name) => mkdtempSync(path.join(w.root, name + "-")) }, exe)
    await b.viewport(1440, 900)
    await b.goto(server.url)
    assert.ok(await settled(b), "the load plan did not appear")

    assert.ok(await b.waitFor("document.querySelectorAll('#ledger input[type=radio][name=scope]').length > 1", 30_000), "the scope control lists no scope: " + (await b.evaluate("document.querySelector('#ledger').innerText")))
    const listed = await radios(b)
    assert.deepEqual(listed.map((r) => r.value), ["", "alpha", "beta", "gone"], "every scope file of the profile, and only those, beside Whole profile")
    assert.match(listed[0].label, /^Whole profile/)
    assert.deepEqual(listed.map((r) => r.checked), [true, false, false, false])

    const refused = cli(w, "--scope", "gone")
    assert.equal(refused.exit, 2)
    const gone = listed.find((r) => r.value === "gone")
    assert.equal(gone.disabled, true, "a scope that fails its check can be checked")
    assert.equal(gone.why, refused.json.error, "the reason is not the engine's sentence")
    assert.ok(gone.row.includes(refused.json.error), "the reason is not shown beside the scope")
    assert.equal(gone.label, "gone", "the radio's name carries more than the scope's name")
    const before = asked.length
    await b.evaluate("document.querySelector('#ledger input[type=radio][value=gone]').click(), true")
    await new Promise((r) => setTimeout(r, 300))
    assert.deepEqual((await radios(b)).map((r) => r.checked), [true, false, false, false], "the refused scope was checked")
    assert.equal(asked.length, before, "a plan was read for the refused scope")

    const preview = cli(w, "--scope", "alpha")
    assert.equal(preview.exit, 3)
    await b.evaluate("document.querySelector('#ledger input[type=radio][value=alpha]').click(), true")
    assert.ok(await b.waitFor("document.querySelector('#ledger').innerText.includes('Limited to scope alpha')"), "checking alpha read no scoped plan")
    assert.ok(await settled(b))
    assert.deepEqual((await radios(b)).map((r) => r.checked), [false, true, false, false])
    assert.deepEqual(await rowsShown(b), preview.json.plan.actions.map((a) => a.target), "the ledger is not the plan agenv load --scope alpha previews")
    assert.match(await b.evaluate("document.querySelector('.plan .sub').innerText"), /^agenv load --scope alpha,/)
    assert.equal(await digestShown(b), preview.json.plan.digest, "the digest is not the one agenv load --scope alpha prints")

    const whole = cli(w)
    await b.evaluate("document.querySelector('#ledger input[type=radio][value=\"\"]').click(), true")
    assert.ok(await b.waitFor("!document.querySelector('#ledger').innerText.includes('Limited to scope')"))
    assert.ok(await settled(b))
    assert.deepEqual((await rowsShown(b)).sort(), whole.json.plan.actions.map((a) => a.target).sort())
    assert.equal(await digestShown(b), whole.json.plan.digest)
  } finally {
    b?.close()
    await server?.close()
    // Chrome's process tree can hold its profile folder for a few seconds after it is ended.
    rmSync(w.root, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 })
  }
})
