// The save approval as a person makes it (F1 of the 2026-12-11 screen audit): the digest a save
// approval names covers every file, tool pin and list entry its preview holds (src/profiles/save.mjs), so the
// ledger must draw each of them, the plan sheet count them, and the one approval follow the ledger's
// last line; a preview holding a kind of change the screen does not draw must offer no approval, only
// the plan as the CLI prints it. A fake engine answers the preview; a real headless browser loads the
// committed ui/dist.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, before, test } from "node:test"
import { startUiServer } from "../src/ui/server.mjs"
import { findBrowser, launchBrowser } from "./helpers/browser.mjs"
import { ROOT } from "./helpers/harness.mjs"

const DIGEST = "b".repeat(64)
const COMMAND = "agenv save --data-root /profiles/sample --approve " + DIGEST
const exe = findBrowser()
const skip = exe ? false : "no Chrome or Edge on this machine to drive the screen"

let answer = null
const session = { machine: "sample-desk", dataRoot: "/profiles/sample", snapshotRoot: "/profiles/snapshot", isSnapshot: false, stateRoot: "/state/sample", includeSecrets: false, platform: "linux", version: "0.0.0" }
const engine = {
  session: async () => ({ status: "satisfied", session }),
  status: async () => ({ status: "satisfied", inventory: { tools: [] }, session }),
  savePreview: async () => answer,
  loadPlan: async () => ({ status: "satisfied", plan: { digest: "c".repeat(64), actions: [] }, lines: [] }),
}

// A save waiting for approval, shaped as src/commands/save.mjs reports it.
function report(parts, lines) {
  return {
    status: "needs-consent",
    preview: { digest: DIGEST, changes: [], pinChanges: [], listChanges: [], listsSkipped: [], authRequirements: [], conflicts: [], refused: [], failures: [], ...parts },
    next: COMMAND.split(" "),
    lines: [...lines, "to write these changes run: " + COMMAND],
  }
}

let tmp, server, b
let loads = 0
before(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "agenv-ui-save-"))
  server = await startUiServer({ engine, distDir: path.join(ROOT, "ui", "dist"), logDir: path.join(tmp, "logs") })
  if (exe) b = await launchBrowser({ tmp: (name) => mkdtempSync(path.join(tmp, name + "-")) }, exe)
})
after(async () => {
  b?.close()
  await server?.close()
  // Chrome's process tree can hold its profile folder for a few seconds after it is ended.
  rmSync(tmp, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 })
})

// Opens the first screen on a fresh page load (a new query, since a changed hash alone reloads
// nothing), chooses Save to profile, and returns the ledger, the plan sheet and the page's buttons.
async function saveScreen(parts, lines) {
  answer = report(parts, lines)
  await b.goto(server.url.replace("/#", "/?load=" + ++loads + "#"))
  await b.waitFor("document.querySelector('#ledger .seg button')")
  await b.evaluate("[...document.querySelectorAll('#ledger .seg button')].find((x) => x.textContent.startsWith('Save to profile')).click(), true")
  assert.ok(await b.waitFor("document.querySelector('.plan h2')?.textContent === 'Save plan' && document.querySelector('#ledger')?.getAttribute('aria-busy') !== 'true' && document.querySelector('#ledger table, #ledger .note')"), "the save plan did not appear")
  return b.evaluate("({ ledger: document.querySelector('#ledger').innerText, sheet: document.querySelector('.plan').innerText, details: document.querySelector('.plan details').textContent, buttons: [...document.querySelectorAll('main button')].map((x) => x.textContent.trim()) })")
}
const approval = (view) => view.buttons.find((x) => /^Approve [0-9a-f]{8}$/.test(x)) ?? null

test("a save that only moves a tool pin shows the pin and counts it on the approval", { skip }, async () => {
  const view = await saveScreen({ pinChanges: [{ id: "sample-cli", from: "1.0.0", to: "1.2.0" }] }, ["pin sample-cli 1.0.0 -> 1.2.0"])
  assert.match(view.ledger, /sample-cli\s+pin\s+1\.0\.0 → 1\.2\.0/)
  assert.match(view.sheet, /This digest covers 1 change\./)
  assert.equal(approval(view), "Approve bbbbbbbb", view.buttons.join(" | "))
})

test("a list change shows every entry it adds or removes, and a list left alone says why", { skip }, async () => {
  const daemon = { id: "sample-daemon", command: "sample-daemon", args: ["--serve"] }
  const view = await saveScreen({
    listChanges: [{ key: "npmGlobals", removed: ["old-cli@1.0.0"], added: ["new-cli@2.0.0"] }, { key: "keepRunning", removed: [], added: [daemon] }],
    listsSkipped: [{ key: "uvTools", reason: "uv is not installed here" }],
  }, ["list npmGlobals: -1 +1 -old-cli@1.0.0 +new-cli@2.0.0", "list keepRunning: -0 +1 +sample-daemon", "list uvTools left as it is: uv is not installed here"])
  for (const shown of ["remove old-cli@1.0.0", "add new-cli@2.0.0", "add " + JSON.stringify(daemon), "uvTools", "uv is not installed here"]) assert.ok(view.ledger.includes(shown), shown + " is not in the ledger")
  assert.match(view.sheet, /This digest covers 3 changes\./)
  assert.equal(approval(view), "Approve bbbbbbbb", view.buttons.join(" | "))
})

test("a preview holding a change the screen cannot draw offers no approval, only the plan the CLI prints", { skip }, async () => {
  const view = await saveScreen({ changes: [{ path: "configs/sample/settings.json", before: "a".repeat(64), after: "c".repeat(64) }], keyChanges: [{ id: "sample-key", from: "old", to: "new" }] }, ["update configs/sample/settings.json", "key sample-key old -> new"])
  assert.equal(approval(view), null, view.buttons.join(" | "))
  assert.ok(view.sheet.includes("key sample-key old -> new"), "the plan line the screen cannot draw is missing")
  assert.ok(view.sheet.includes(COMMAND), "the approving command is missing")
})
