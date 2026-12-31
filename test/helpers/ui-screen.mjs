// The local screen in a real browser: a fake engine answers each read and change, and a real headless browser loads the
// committed ui/dist.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startUiServer } from '../../src/ui/server.mjs';
import { findBrowser, launchBrowser } from './browser.mjs';
import { ROOT } from './harness.mjs';

export const exe = findBrowser()
export const skip = exe ? false : "no Chrome or Edge on this machine to drive the screen"
export const DIGEST = "3f9a1c0e" + "7".repeat(56)

export const session = { machine: "sample-desk", dataRoot: "/profiles/sample", snapshotRoot: "/profiles/snapshot", isSnapshot: false, stateRoot: "/state/sample", includeSecrets: false, platform: "linux", version: "0.0.0" }
export const empty = { changes: [], pinChanges: [], listChanges: [], listsSkipped: [], authRequirements: [], conflicts: [], refused: [], failures: [] }
export const preview = (digest, parts) => ({ status: "needs-consent", preview: { digest, ...empty, ...parts }, next: ["agenv", "save", "--data-root", "/profiles/sample", "--approve", digest], lines: ["update configs/sample.json", "to write these changes run: agenv save --approve " + digest] })
export const matching = { status: "satisfied", preview: { digest: "0".repeat(64), ...empty }, lines: ["nothing to save; the profile matches this machine"] }
export const differs = preview(DIGEST, { changes: [{ path: "configs/sample.json", before: "a".repeat(64), after: "b".repeat(64) }] })
export const gate = () => { let open; const p = new Promise((r) => { open = r }); return { p, open } }

// Each read and change answers what the test sets; calls records every engine call by name.
export function fakeEngine() {
  const calls = []
  const answers = {
    status: { status: "satisfied", inventory: { tools: [] }, signing: { status: "available" }, pending: [], problems: [], session },
    savePreview: differs,
    loadPlan: { status: "satisfied", plan: { digest: "c".repeat(64), actions: [] }, lines: [] },
    saveApply: { status: "changed", written: ["configs/sample.json"] },
    journal: { runs: [] },
    tags: { status: "unavailable", exitCode: 2, error: "/profiles/sample is not the top of a git repository" },
    tagsCreatePlan: { status: "satisfied", lines: ["already tagged"] },
    tagsCreateApply: { status: "changed", lines: [] },
    loadApply: { status: "changed", results: [] },
    loadScopes: { status: "satisfied", scopes: [] },
    session: { status: "satisfied", session },
    catalog: { status: "satisfied", entries: [] },
    recommendations: { recommendations: [] },
    contributions: { drafts: [] },
  }
  const engine = Object.fromEntries(Object.keys(answers).map((name) => [name, async (arg) => { calls.push(name); const a = answers[name]; return typeof a === "function" ? a(arg) : a }]))
  return { engine, answers, calls }
}

export async function withScreen(t, body) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "agenv-ui-screen-"))
  const fake = fakeEngine()
  let server = null, b = null
  try {
    server = await startUiServer({ engine: fake.engine, distDir: path.join(ROOT, "ui", "dist"), logDir: path.join(tmp, "logs") })
    b = await launchBrowser({ tmp: (name) => mkdtempSync(path.join(tmp, name + "-")) }, exe)
    let n = 0
    // A fresh page load (a new query, since a changed hash alone reloads nothing), then the direction
    // named, if any, chosen as a person chooses it; the screen opens on Load.
    const open = async (direction) => {
      await b.goto(server.url.replace("/#", "/?n=" + ++n + "#"))
      if (!direction) return
      await b.waitFor("document.querySelector('#ledger .seg button')")
      await b.evaluate("[...document.querySelectorAll('#ledger .seg button')].find((x) => x.textContent.startsWith(" + JSON.stringify(direction) + ")).click(), true")
      assert.ok(await b.waitFor("document.querySelector('#ledger [aria-pressed=true]')?.textContent.startsWith(" + JSON.stringify(direction) + ")"), direction + " was not chosen")
    }
    await body({ ...fake, b, open, server })
  } finally {
    b?.close()
    await server?.close()
    // Chrome's process tree can hold its profile folder for a few seconds after it is ended.
    rmSync(tmp, { recursive: true, force: true, maxRetries: 50, retryDelay: 200 })
  }
}

export const ledger = (b) => b.evaluate("document.querySelector('#ledger')?.innerText ?? ''")
export const sheet = (b) => b.evaluate("document.querySelector('.plan')?.innerText ?? ''")
// Settled: the ledger drew its plan and the header the session facts, which the banner's start line reads.
export const settled = (b) => b.waitFor("document.querySelector('#ledger') && document.querySelector('#ledger').getAttribute('aria-busy') !== 'true' && !document.querySelector('#ledger [role=status]')?.textContent.startsWith('Reading') && document.querySelector('.bar:not([aria-busy]) .facts')")
export const click = (b, name) => b.evaluate("(() => { const el = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === " + JSON.stringify(name) + "); if (!el || el.disabled) return false; el.click(); return true })()")
// The plan's approval, which follows the ledger's last line.
export const approve = (b) => b.evaluate("(() => { const el = [...document.querySelectorAll('#ledger .approve button')].find((x) => /^Approve [0-9a-f]{8}$/.test(x.textContent.trim())); el?.click(); return el?.textContent.trim() ?? null })()")
export const approval = (name) => "[...document.querySelectorAll('#ledger .approve button')].some((x) => x.textContent === " + JSON.stringify(name) + ")"
