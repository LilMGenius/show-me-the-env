// The Save screen as a person approves it (F1 of the 2026-12-11 screen audit): the digest a save
// approval names covers every file, tool pin and list entry its preview holds (src/save.mjs), so the
// screen must draw each of them and count them on its button, and a preview holding a kind of
// change the screen does not draw must offer no button, only the plan as the CLI prints it. A fake
// engine answers the preview; a real headless browser loads the committed ui/dist.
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
const engine = {
  status: async () => ({ status: "satisfied", inventory: { tools: [] } }),
  savePreview: async () => answer,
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
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

// Opens the Save screen on a fresh page load (a new query, since a changed hash alone reloads
// nothing) and returns what the person sees in it.
async function saveScreen(parts, lines) {
  answer = report(parts, lines)
  await b.goto(server.url.replace("/#", "/?load=" + ++loads + "#"))
  assert.ok(await b.waitFor("document.querySelector('main h1')?.textContent === 'This machine'"), "the window did not open")
  await b.evaluate("[...document.querySelectorAll('nav button')].find((x) => x.textContent === 'Save').click(), true")
  assert.ok(await b.waitFor("document.querySelector('main h1')?.textContent === 'Save' && document.querySelector('main').innerText.includes('Saving would make these changes')"), "the Save screen did not show the preview")
  return b.evaluate("({ text: document.querySelector('main').innerText, buttons: [...document.querySelectorAll('main button')].map((x) => x.textContent.trim()) })")
}
const approval = (view) => view.buttons.find((x) => /^Save \d+ changes?…$/.test(x)) ?? null

test("a save that only moves a tool pin shows the pin and counts it on the button", { skip }, async () => {
  const view = await saveScreen({ pinChanges: [{ id: "sample-cli", from: "1.0.0", to: "1.2.0" }] }, ["pin sample-cli 1.0.0 -> 1.2.0"])
  assert.match(view.text, /sample-cli\s+1\.0\.0\s+1\.2\.0/)
  assert.equal(approval(view), "Save 1 change…", view.buttons.join(" | "))
})

test("a list change shows every entry it adds or removes, and a list left alone says why", { skip }, async () => {
  const daemon = { id: "sample-daemon", command: "sample-daemon", args: ["--serve"] }
  const view = await saveScreen({
    listChanges: [{ key: "npmGlobals", removed: ["old-cli@1.0.0"], added: ["new-cli@2.0.0"] }, { key: "keepRunning", removed: [], added: [daemon] }],
    listsSkipped: [{ key: "uvTools", reason: "uv is not installed here" }],
  }, ["list npmGlobals: -1 +1 -old-cli@1.0.0 +new-cli@2.0.0", "list keepRunning: -0 +1 +sample-daemon", "list uvTools left as it is: uv is not installed here"])
  for (const shown of ["old-cli@1.0.0", "new-cli@2.0.0", JSON.stringify(daemon), "uv is not installed here"]) assert.ok(view.text.includes(shown), shown + " is not on the screen")
  assert.equal(approval(view), "Save 3 changes…", view.buttons.join(" | "))
})

test("a preview holding a change the screen cannot draw offers no button, only the plan the CLI prints", { skip }, async () => {
  const view = await saveScreen({ changes: [{ path: "configs/sample/settings.json", before: "a".repeat(64), after: "c".repeat(64) }], keyChanges: [{ id: "sample-key", from: "old", to: "new" }] }, ["update configs/sample/settings.json", "key sample-key old -> new"])
  assert.equal(approval(view), null, view.buttons.join(" | "))
  assert.ok(view.text.includes("key sample-key old -> new"), "the plan line the screen cannot draw is missing")
  assert.ok(view.text.includes(COMMAND), "the approving command is missing")
})
