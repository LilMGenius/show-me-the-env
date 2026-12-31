// The first screen in each of its states, as a person sees it in a real browser: reading, matches,
// differs, unknown (doctor failed), stopped (the server gone), stale, applying, failed and receipt,
// and every other section closed until it is opened.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approval, approve, click, differs, fakeEngine, gate, ledger, matching, preview, session, settled, sheet, skip, withScreen } from './helpers/ui-screen.mjs';

const NEWER = "6c04e1b2" + "8".repeat(56)

test("the first screen in each of its states", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers, calls }) => {
    await t.test("reading shows what it reads and no approval until the plan arrives", async () => {
      const held = gate()
      answers.savePreview = () => held.p.then(() => differs)
      await open("Save to profile")
      assert.ok(await b.waitFor("document.querySelector('#ledger')?.innerText.includes('Reading the save preview')"), await ledger(b))
      assert.equal(await b.evaluate("[...document.querySelectorAll('button')].some((x) => x.textContent.startsWith('Approve'))"), false)
      held.open()
      assert.ok(await b.waitFor(approval("Approve 3f9a1c0e")), await ledger(b))
      answers.savePreview = differs
    })

    await t.test("matches says so in one line with the time it was read", async () => {
      answers.savePreview = matching
      await open("Save to profile")
      await settled(b)
      assert.match(await ledger(b), /Nothing to save: the profile matches this machine\. Read \d\d:\d\d:\d\d\./)
      assert.match(await sheet(b), /Nothing to approve\./)
      answers.savePreview = differs
    })

    await t.test("differs draws the line, counts it and names the digest on the approval", async () => {
      await open("Save to profile")
      await settled(b)
      assert.match(await ledger(b), /Files\s*1[\s\S]*configs\/sample\.json\s+update/)
      assert.match(await sheet(b), /This digest covers 1 change\./)
      assert.equal(await b.evaluate("document.querySelector('#ledger [aria-pressed=true]')?.textContent"), "Save to profile1")
    })

    await t.test("unknown: a doctor that could not run counts nothing as matching and offers no approval", async () => {
      answers.status = { status: "unavailable", exitCode: 2, error: "git exited 128", lines: ["git exited 128"], session }
      await open()
      await settled(b)
      assert.match(await ledger(b), /Doctor could not run: git exited 128\. Nothing is counted as matching/)
      assert.match(await sheet(b), /No plan to approve/)
      answers.status = fakeEngine().answers.status
    })

    await t.test("stale: a changed plan replaces the ledger and writes nothing", async () => {
      answers.saveApply = () => preview(NEWER, { changes: [{ path: "configs/other.json", before: null, after: "d".repeat(64) }] })
      await open("Save to profile")
      await settled(b)
      await approve(b)
      assert.ok(await b.waitFor("document.activeElement?.classList.contains('confirm-q')", 5000), "the confirm step did not take focus")
      await click(b, "Save 1 change")
      assert.ok(await b.waitFor("document.querySelector('#ledger').innerText.includes('nothing was written')"), await ledger(b))
      assert.match(await ledger(b), /configs\/other\.json\s+add/)
      assert.ok(!(await ledger(b)).includes("configs/sample.json"), "the stale line is still drawn")
      assert.ok(await b.waitFor(approval("Approve 6c04e1b2")), await ledger(b))
      assert.equal(calls.filter((c) => c === "saveApply").length, 1)
      answers.saveApply = fakeEngine().answers.saveApply
    })

    await t.test("applying keeps both keys in place, disabled, until the engine answers", async () => {
      const held = gate()
      answers.saveApply = () => held.p.then(() => ({ status: "changed", written: ["configs/sample.json"] }))
      await open("Save to profile")
      await settled(b)
      await approve(b)
      await b.waitFor("document.activeElement?.classList.contains('confirm-q')", 5000)
      await click(b, "Save 1 change")
      assert.ok(await b.waitFor("document.querySelector('.confirm [aria-busy=true]')?.disabled === true"), await ledger(b))
      assert.match(await ledger(b), /Running\./)
      held.open()
      assert.ok(await b.waitFor("document.querySelector('.receipt')"), await sheet(b))
      answers.saveApply = fakeEngine().answers.saveApply
    })

    await t.test("failed: a 422 shows the engine's lines, never a success", async () => {
      answers.saveApply = { status: "failed", lines: ["sample failure: the disk is full"] }
      await open("Save to profile")
      await settled(b)
      const reads = calls.filter((c) => c === "savePreview").length
      await approve(b)
      await b.waitFor("document.activeElement?.classList.contains('confirm-q')", 5000)
      await click(b, "Save 1 change")
      assert.ok(await b.waitFor("document.querySelector('.failure')?.innerText.includes('sample failure: the disk is full')"), await sheet(b))
      assert.match(await sheet(b), /The save failed/)
      assert.equal(await b.evaluate("Boolean(document.querySelector('.receipt'))"), false)
      assert.equal(await b.evaluate("document.querySelector('.plan .badge.state')?.textContent"), "Failed")
      assert.ok(await b.waitFor("document.activeElement?.classList.contains('failure')", 5000), "focus did not move to the failure")
      const deadline = Date.now() + 5000
      while (calls.filter((c) => c === "savePreview").length <= reads && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
      assert.ok(calls.filter((c) => c === "savePreview").length > reads, "the plan was not read again after the failure")
      answers.saveApply = fakeEngine().answers.saveApply
    })

    await t.test("a confirm step belongs to its own plan: switching direction drops it", async () => {
      answers.loadPlan = { status: "needs-consent", plan: { digest: "7c1e2a90" + "2".repeat(56), actions: [{ actionId: "l1", adapterId: "files", operation: "configure", target: "configs/sample.json", requires: "none" }] }, lines: [] }
      await open("Save to profile")
      await settled(b)
      await approve(b)
      await b.waitFor("document.activeElement?.classList.contains('confirm-q')", 5000)
      await b.evaluate("[...document.querySelectorAll('#ledger .seg button')].find((x) => x.textContent.startsWith('Load from profile')).click(), true")
      assert.ok(await b.waitFor("document.querySelector('.plan h2')?.textContent === 'Load plan'"))
      assert.equal(await b.evaluate("Boolean(document.querySelector('.confirm'))"), false, "the save confirm step followed into the load plan")
      assert.ok(await b.evaluate(approval("Approve 7c1e2a90")))
      answers.loadPlan = fakeEngine().answers.loadPlan
    })

    await t.test("receipt: the written files, the commit and the push the engine returned, then the new plan", async () => {
      // publishSnapshot returns the commit alone: a save tags nothing (src/profiles/snapshot.mjs).
      answers.saveApply = () => { answers.savePreview = matching; return { status: "changed", written: ["configs/sample.json"], pushed: { commit: "e".repeat(40) } } }
      await open("Save to profile")
      await settled(b)
      await approve(b)
      await b.waitFor("document.activeElement?.classList.contains('confirm-q')", 5000)
      await click(b, "Save 1 change")
      assert.ok(await b.waitFor("document.querySelector('.receipt')?.innerText.includes('commit eeeeeeeeeeee, pushed')"), await sheet(b))
      assert.match(await sheet(b), /Saved 3f9a1c0e[\s\S]*wrote configs\/sample\.json[\s\S]*commit eeeeeeeeeeee, pushed/)
      assert.ok(await b.waitFor("document.querySelector('#ledger').innerText.includes('Nothing to save')"), await ledger(b))
      answers.savePreview = differs
      answers.saveApply = fakeEngine().answers.saveApply
    })

    await t.test("cancel returns focus to the approval and sends nothing", async () => {
      await open("Save to profile")
      await settled(b)
      const before = calls.filter((c) => c === "saveApply").length
      await approve(b)
      await b.waitFor("document.activeElement?.classList.contains('confirm-q')", 5000)
      await click(b, "Cancel")
      assert.ok(await b.waitFor("document.activeElement?.textContent === 'Approve 3f9a1c0e'", 5000))
      assert.equal(calls.filter((c) => c === "saveApply").length, before)
    })

    await t.test("every other section is closed and unread until it is opened", async () => {
      calls.length = 0
      await open()
      await settled(b)
      assert.deepEqual(await b.evaluate("[...document.querySelectorAll('details')].filter((d) => d.open).map((d) => d.id)"), [])
      for (const name of ["tags", "journal", "catalog", "recommendations", "contributions"]) assert.ok(!calls.includes(name), name + " was read before its section opened")
      await b.evaluate("document.querySelector('#history > summary').click(), true")
      assert.ok(await b.waitFor("document.querySelector('#history').innerText.includes('is not the top of a git repository')"))
      assert.ok(calls.includes("tags") && calls.includes("journal"))
      assert.ok(!calls.includes("catalog"))
    })

    await t.test("a tag for the profile's HEAD is created only through its preview and digest", async () => {
      const TAGD = "5a5a5a5a" + "9".repeat(56)
      let sent = null
      answers.tags = { status: "satisfied", dataRoot: "/profiles/sample", origin: null, keep: 30, timeZone: "UTC", tags: [{ name: "20261210-090000", commit: "a".repeat(40), local: true, remote: null }], retention: { prune: [], nextSync: [] }, others: [] }
      answers.tagsCreatePlan = { status: "needs-consent", preview: { name: "20261211-101500", commit: "b".repeat(40), digest: TAGD }, lines: ["tag bbbbbbbbbbbb 20261211-101500 here", "to create it run: agenv tags create --approve " + TAGD] }
      answers.tagsCreateApply = (arg) => { sent = arg; return { status: "changed", lines: ["tagged bbbbbbbbbbbb 20261211-101500 here"] } }
      await open()
      await settled(b)
      await b.evaluate("document.querySelector('#history > summary').click(), true")
      assert.ok(await b.waitFor("document.querySelector('#history').innerText.includes('20261210-090000')"))
      await click(b, "Preview a tag for the profile's HEAD")
      assert.ok(await b.waitFor("[...document.querySelectorAll('#history button')].some((x) => x.textContent === 'Approve the tag 5a5a5a5a')"), await b.evaluate("document.querySelector('#history').innerText"))
      assert.equal(sent, null, "nothing is sent before the approval")
      await click(b, "Approve the tag 5a5a5a5a")
      assert.ok(await b.waitFor("document.activeElement?.classList.contains('confirm-q')", 5000))
      await click(b, "Create the tag")
      assert.ok(await b.waitFor("document.querySelector('#history').innerText.includes('tagged bbbbbbbbbbbb 20261211-101500 here')"))
      assert.deepEqual(sent, { digest: TAGD })
    })

    await t.test("a load limited to a scope reads and approves with that scope", async () => {
      const SCOPED = "c0ffee00" + "1".repeat(56)
      let sent = null
      answers.loadPlan = (scope) => (scope === "build-image"
        ? { status: "needs-consent", plan: { digest: SCOPED, actions: [{ actionId: "s1", adapterId: "files", operation: "configure", target: "configs/shell/prompt.toml", requires: "none" }] }, next: ["agenv", "load", "--scope", "build-image", "--approve", SCOPED], lines: ["to apply this plan run: agenv load --scope build-image --approve " + SCOPED] }
        : { status: "satisfied", plan: { digest: "c".repeat(64), actions: [] }, lines: [] })
      answers.loadApply = (arg) => { sent = arg; return { status: "changed", results: [{ actionId: "s1", operation: "configure", status: "changed", summary: "wrote configs/shell/prompt.toml" }] } }
      answers.loadScopes = { status: "satisfied", scopes: [{ name: "build-image" }] }
      await open()
      await settled(b)
      await b.waitFor("document.querySelector('#ledger input[type=radio][value=build-image]')")
      await b.evaluate("document.querySelector('#ledger input[type=radio][value=build-image]').click(), true")
      assert.ok(await b.waitFor("document.querySelector('#ledger').innerText.includes('configs/shell/prompt.toml') && document.querySelector('#ledger').innerText.includes('Limited to scope build-image')"), await ledger(b))
      assert.match(await sheet(b), /agenv load --scope build-image/)
      await approve(b)
      await b.waitFor("document.activeElement?.classList.contains('confirm-q')", 5000)
      await click(b, "Load 1 step")
      assert.ok(await b.waitFor("document.querySelector('div.receipt')?.innerText.includes('wrote configs/shell/prompt.toml')"), await sheet(b))
      assert.deepEqual(sent, { digest: SCOPED, scope: "build-image" })
    })
  })
})

test("stopped: with the server gone the page says so once and keeps the last read, dimmed", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, server }) => {
    await open("Save to profile")
    await settled(b)
    await server.close()
    await click(b, "Read again")
    assert.ok(await b.waitFor("document.querySelector('.banner')?.innerText.includes('agenv ui stopped at')"), await b.evaluate("document.body.innerText"))
    assert.match(await b.evaluate("document.querySelector('.banner').innerText"), /agenv ui --data-root \/profiles\/sample/)
    assert.equal(await b.evaluate("document.querySelector('main').inert"), true)
    assert.ok((await ledger(b)).includes("configs/sample.json"), "the last read is gone")
  })
})

// What a load found beside its changes (check, docs/LOAD-RESULT.md) is said in words, and none of it reads as a match.
const findings = (parts) => ({ matches: false, differs: [], unread: [], missing: [], unsupported: [], separate: [], restart: [], leftOut: [], ...parts })
test("a load with nothing to change says what keeps the machine from matching", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers }) => {
    const idle = (status, parts) => ({ status, plan: { digest: "9a8b7c6d" + "1".repeat(56), actions: [] }, check: findings(parts), lines: ["as the CLI prints it"] })
    await t.test("only a restart left", async () => {
      answers.loadPlan = idle("needs-restart", { restart: ["Containers", "VirtualMachinePlatform"] })
      await open()
      await settled(b)
      const said = await ledger(b)
      assert.match(said, /Nothing to load\. Read \d\d:\d\d:\d\d\./)
      assert.match(said, /Restart Windows to finish Containers, VirtualMachinePlatform\. agenv does not restart it\./)
      assert.doesNotMatch(said, /matches the profile/)
      assert.equal(await b.evaluate("document.querySelector('.plan .badge.state')?.textContent"), "Waiting for a restart")
      assert.match(await sheet(b), /Nothing to approve\./)
      assert.doesNotMatch(await sheet(b), /cannot run/)
    })
    await t.test("a section another command applies", async () => {
      answers.loadPlan = idle("needs-command", { separate: [{ target: "ignoredSync", reason: "its task is not registered; run pwsh repair.ps1" }] })
      await open()
      await settled(b)
      assert.match(await ledger(b), /ignoredSync\s+applied by its own command\s+its task is not registered; run pwsh repair\.ps1/)
      assert.equal(await b.evaluate("document.querySelector('.plan .badge.state')?.textContent"), "Waiting for a command")
      assert.match(await sheet(b), /Nothing to approve\./)
    })
    await t.test("missing, unread and not possible here", async () => {
      answers.loadPlan = idle("failed", { missing: ["configs/gone.json"], unread: [{ target: "skillLinks", reason: "the root would not answer" }], unsupported: [{ target: "windowsSettings Containers", reason: "this Windows edition does not have it" }] })
      await open()
      await settled(b)
      const said = await ledger(b)
      assert.match(said, /Nothing to load, but this machine is not known to match the profile\. Read/)
      assert.match(said, /configs\/gone\.json\s+missing from the profile/)
      assert.match(said, /skillLinks\s+could not be read\s+the root would not answer/)
      assert.match(said, /windowsSettings Containers\s+not possible here\s+this Windows edition does not have it/)
      assert.match(await sheet(b), /Nothing to approve\./)
    })
  })
})

test("a plan and its receipt name the restart that finishes them, and a blocked change is listed once", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers }) => {
    const actions = [
      { actionId: "f1", adapterId: "files", operation: "configure", target: "configs/a.json", requires: "none" },
      { actionId: "g1", adapterId: "lists", operation: "configure", target: "ghExtensions", requires: "blocked", blocked: { status: "unsupported", code: "missing-manager", reason: "gh is not on PATH" } },
    ]
    const waiting = findings({ unread: [{ target: "ghExtensions", reason: "gh is not on PATH" }], restart: ["Containers"] })
    answers.loadPlan = { status: "needs-consent", plan: { digest: "5e6f7a8b" + "2".repeat(56), actions }, check: waiting, lines: [] }
    answers.loadApply = { status: "changed", results: [{ actionId: "f1", operation: "configure", status: "changed", summary: "wrote configs/a.json" }], check: findings({ restart: ["Containers"] }) }
    await open()
    await settled(b)
    const said = await ledger(b)
    assert.match(said, /Restart Windows to finish Containers\./)
    assert.equal(said.split("ghExtensions").length, 2, said)
    await approve(b)
    await b.waitFor("document.activeElement?.classList.contains('confirm-q')", 5000)
    await click(b, "Load 1 step")
    assert.ok(await b.waitFor("document.querySelector('.receipt')?.innerText.includes('Restart Windows to finish Containers.')"), await sheet(b))
  })
})

// The page below the header holds still while doctor reads this machine (visual-qa G6, reviews of
// 2026-12-11): the session facts are fixed when agenv ui starts, so they are not held behind doctor,
// and paths long enough to wrap do not push the ledger down when doctor answers.
test("the ledger holds its place when the session facts arrive", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers }) => {
    const held = gate()
    const deep = "/profiles/" + "a-folder-with-a-long-invented-name/".repeat(4)
    const long = { ...session, dataRoot: deep + "sample", stateRoot: deep + "state", snapshotRoot: deep + "snapshot" }
    answers.session = { status: "satisfied", session: long }
    const facts = { ...answers.status, session: long }
    answers.status = () => held.p.then(() => facts)
    await b.viewport(390, 844)
    await open()
    assert.ok(await b.waitFor("document.querySelector('#ledger')?.getAttribute('aria-busy') !== 'true' && document.querySelector('#ledger .matches')"), await ledger(b))
    const before = await b.evaluate("document.querySelector('#ledger').getBoundingClientRect().top")
    held.open()
    assert.ok(await b.waitFor("document.querySelector('#ledger .sub')?.innerText.includes('commit signing works')"), "doctor's answer never arrived")
    const after = await b.evaluate("document.querySelector('#ledger').getBoundingClientRect().top")
    assert.ok(Math.abs(after - before) <= 2, "the ledger moved " + Math.round(after - before) + " px when doctor answered")
    assert.ok((await b.evaluate("document.querySelector('.facts').innerText")).includes(long.dataRoot), "the header lost the profile path")
  })
})

// A label in the header never breaks inside its word (visual-qa round 3, C4): at 320 px a long machine
// name squeezed "Machine" to "Machin / e".
test("the header's labels keep their words at 320 px", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers }) => {
    answers.session = { status: "satisfied", session: { ...session, machine: "sample-workstation-with-a-long-name" } }
    await b.viewport(320, 844)
    await open()
    await settled(b)
    const labels = await b.evaluate("[...document.querySelectorAll('.facts dt')].map((dt) => ({ text: dt.textContent, lines: Math.round(dt.getBoundingClientRect().height / parseFloat(getComputedStyle(dt).lineHeight)) }))")
    assert.deepEqual(labels.filter((l) => l.lines > 1).map((l) => l.text), [], "a header label broke inside its word: " + JSON.stringify(labels))
  })
})

// The controls hold their place when doctor answers (visual-qa round 3, G6): at 390 px the line under the
// ledger's title gained doctor's facts and a second line, pushing the direction keys and the rows down.
test("the direction keys hold their place when doctor answers", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers }) => {
    const held = gate()
    const facts = { ...answers.status, signing: { status: "not-checked" } }
    answers.status = () => held.p.then(() => facts)
    await b.viewport(390, 844)
    await open()
    assert.ok(await b.waitFor("document.querySelector('#ledger')?.getAttribute('aria-busy') !== 'true' && document.querySelector('#ledger .seg button')"))
    const before = await b.evaluate("document.querySelector('#ledger .seg').getBoundingClientRect().top")
    held.open()
    assert.ok(await b.waitFor("document.querySelector('#ledger .sub')?.innerText.includes('commit signing not checked')"), "doctor's answer never arrived")
    const after = await b.evaluate("document.querySelector('#ledger .seg').getBoundingClientRect().top")
    assert.ok(Math.abs(after - before) <= 2, "the direction keys moved " + Math.round(after - before) + " px when doctor answered")
  })
})

// The ledger's rows hold their place when the scope list answers after the plan (visual-qa round 3,
// G6): the list grew from its reading line to every scope above rows already drawn.
test("the ledger's rows hold their place when the scope list answers late", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers }) => {
    const held = gate()
    answers.loadScopes = () => held.p.then(() => ({ status: "satisfied", scopes: [{ name: "build-image" }, { name: "docs-only" }, { name: "lab-image" }] }))
    answers.loadPlan = { status: "needs-consent", plan: { digest: "5e6f7a8b" + "2".repeat(56), actions: [{ actionId: "a1", adapterId: "files", operation: "configure", target: "configs/late/scopes.json", requires: "none" }] }, lines: [] }
    await open()
    assert.ok(await b.waitFor("document.querySelector('#ledger .seg button .n') && document.querySelector('#ledger').getAttribute('aria-busy') !== 'true'"))
    await new Promise((r) => setTimeout(r, 300))
    const before = await b.evaluate("document.querySelector('#ledger table.rows')?.getBoundingClientRect().top ?? null")
    held.open()
    assert.ok(await b.waitFor("document.querySelectorAll('#ledger input[type=radio]').length === 4 && document.querySelector('#ledger table.rows')"), await ledger(b))
    const after = await b.evaluate("document.querySelector('#ledger table.rows').getBoundingClientRect().top")
    assert.ok(before === null || Math.abs(after - before) <= 2, "the rows moved " + Math.round(after - (before ?? after)) + " px when the scope list answered")
  })
})
