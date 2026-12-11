// The approval follows the ledger (founder ruling of 2026-12-11, ruling 1): the Approve button and
// its confirm step come after the last line of the ledger, in document order and on screen, so a
// person passes every line before reaching it, at a desktop and a phone width. A fake engine
// answers a 250-line plan in both directions; a real headless browser loads the committed ui/dist.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { startUiServer } from "../src/ui/server.mjs"
import { findBrowser, launchBrowser } from "./helpers/browser.mjs"
import { ROOT } from "./helpers/harness.mjs"

const exe = findBrowser()
const skip = exe ? false : "no Chrome or Edge on this machine to drive the screen"
const ROWS = 250
const DIGEST = "4b1d2c3e" + "5".repeat(56)
const session = { machine: "sample-desk", dataRoot: "/profiles/sample", snapshotRoot: "/profiles/snapshot", isSnapshot: false, stateRoot: "/state/sample", includeSecrets: false, platform: "linux", version: "0.0.0" }
const files = Array.from({ length: ROWS }, (_, i) => "configs/sample/part-" + String(i + 1).padStart(3, "0") + ".json")
const none = { pinChanges: [], listChanges: [], listsSkipped: [], authRequirements: [], conflicts: [], refused: [], failures: [] }
const engine = {
  session: async () => ({ status: "satisfied", session }),
  status: async () => ({ status: "satisfied", inventory: { tools: [] }, signing: { status: "available" }, pending: [], problems: [], session }),
  savePreview: async () => ({ status: "needs-consent", preview: { digest: DIGEST, changes: files.map((p) => ({ path: p, before: "a".repeat(64), after: "b".repeat(64) })), ...none }, next: ["agenv", "save", "--approve", DIGEST], lines: ["to write these changes run: agenv save --approve " + DIGEST] }),
  loadPlan: async () => ({ status: "needs-consent", plan: { digest: DIGEST, actions: files.map((p, i) => ({ actionId: "a" + i, adapterId: "files", operation: "configure", target: p, requires: "none" })) }, next: ["agenv", "load", "--approve", DIGEST], lines: ["to apply this plan run: agenv load --approve " + DIGEST] }),
  loadScopes: async () => ({ status: "satisfied", scopes: [] }),
}

// Where the approval and the ledger's last line sit, in viewport pixels. Directly after means nothing
// titled stands between them in document order (no heading of another section) and at most 80 px of
// screen separate them.
const MEASURE = `(() => {
  const button = [...document.querySelectorAll("button")].find((x) => /^Approve [0-9a-f]{8}$/.test(x.textContent.trim()))
  const last = [...document.querySelectorAll("#ledger table.rows tr")].at(-1)
  if (!button || !last) return null
  const b = button.getBoundingClientRect()
  const r = last.getBoundingClientRect()
  const between = document.createRange()
  between.setStartAfter(last)
  between.setEndBefore(button)
  const headings = [...document.querySelectorAll("h1, h2, h3")].filter((h) => between.intersectsNode(h)).map((h) => h.textContent)
  return { top: b.top, bottom: b.bottom, lastRowBottom: r.bottom, height: innerHeight, disabled: button.disabled, after: Boolean(last.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING), headings }
})()`

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test("a " + ROWS + "-line plan puts its approval after the last line at " + width + "x" + height, { skip }, async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "agenv-ui-approval-"))
    let server = null, b = null
    try {
      server = await startUiServer({ engine, distDir: path.join(ROOT, "ui", "dist"), logDir: path.join(tmp, "logs") })
      b = await launchBrowser({ tmp: (name) => mkdtempSync(path.join(tmp, name + "-")) }, exe)
      await b.viewport(width, height)
      await b.goto(server.url)
      assert.ok(await b.waitFor("document.querySelectorAll('#ledger table.rows tbody tr:not(.group)').length === " + ROWS + " && document.querySelector('#ledger').getAttribute('aria-busy') !== 'true'"), "the ledger did not draw " + ROWS + " lines")
      const first = await b.evaluate(MEASURE)
      assert.ok(first, "no Approve button")
      assert.ok(first.top >= first.height, "the Approve button is inside the first viewport: " + JSON.stringify(first))
      assert.ok(first.top >= first.lastRowBottom, "the Approve button sits above the ledger's last line: " + JSON.stringify(first))
      assert.ok(first.after, "the Approve button comes before the ledger's last line in document order")
      assert.deepEqual(first.headings, [], "a section stands between the ledger's last line and the Approve button")
      assert.ok(first.top - first.lastRowBottom <= 80, "the Approve button is not directly under the ledger's last line: " + JSON.stringify(first))

      await b.evaluate("window.scrollTo(0, document.documentElement.scrollHeight), true")
      await b.waitFor("new Promise((r) => requestAnimationFrame(() => r(true)))")
      const end = await b.evaluate(MEASURE)
      assert.ok(end.top >= 0 && end.bottom <= end.height, "scrolled to the end, the Approve button is not in view: " + JSON.stringify(end))
      assert.equal(end.disabled, false)

      await b.evaluate("[...document.querySelectorAll('button')].find((x) => /^Approve [0-9a-f]{8}$/.test(x.textContent.trim())).click(), true")
      assert.ok(await b.waitFor("document.activeElement?.classList.contains('confirm-q')", 5000), "the confirm step did not take focus")
      const confirm = await b.evaluate("(() => { const c = document.querySelector('.confirm'); const last = [...document.querySelectorAll('#ledger table.rows tr')].at(-1); return { top: c.getBoundingClientRect().top, lastRowBottom: last.getBoundingClientRect().bottom, after: Boolean(last.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) } })()")
      assert.ok(confirm.after && confirm.top >= confirm.lastRowBottom, "the confirm step is not after the ledger's last line: " + JSON.stringify(confirm))
    } finally {
      b?.close()
      await server?.close()
      // Chrome's process tree can hold its profile folder for a few seconds after it is ended.
      rmSync(tmp, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 })
    }
  })
}

