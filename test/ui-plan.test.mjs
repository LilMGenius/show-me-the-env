// A plan on the local screen, from its first read to the approval and the receipt.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approval, approve, click, differs, fakeEngine, gate, ledger, matching, settled, sheet, skip, withScreen } from './helpers/ui-screen.mjs';

// The first open selects Load (founder ruling of 2026-12-11, ruling 4): a person opening the screen
// on a machine is first asked what the profile would bring onto it.
test("the first open selects Load and draws the load plan", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers }) => {
    answers.loadPlan = { status: "needs-consent", plan: { digest: "1d2e3f40" + "6".repeat(56), actions: [{ actionId: "f1", adapterId: "files", operation: "configure", target: "configs/first/open.json", requires: "none" }] }, lines: [] }
    await open()
    await settled(b)
    assert.match(await b.evaluate("document.querySelector('#ledger [aria-pressed=true]')?.textContent ?? ''"), /^Load from profile/)
    assert.equal(await b.evaluate("document.querySelector('.plan h2')?.textContent"), "Load plan")
    assert.match(await ledger(b), /configs\/first\/open\.json\s+set up/)
    assert.ok(!(await ledger(b)).includes("configs/sample.json"), "the ledger draws the save preview")
    assert.ok(await b.evaluate(approval("Approve 1d2e3f40")), "the load plan's approval is missing")
  })
})

// A list leaves an item out for one of several reasons (a tool's pin installs it, its maker replaced it, it ships with its host), so
// the line says that it is out and the reason stands beside it.
test("an item a list leaves out is shown with its own reason", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers }) => {
    answers.loadPlan = { status: "satisfied", plan: { digest: "2d2e3f40" + "6".repeat(56), actions: [] }, lines: [], lists: [{ key: "packageLists.wingetPackages", declared: 0, present: 0, missing: 0, skipped: ["Example.Old was replaced by Example.New"] }] }
    await open()
    await settled(b)
    const line = await b.evaluate("[...document.querySelectorAll('#ledger tr')].find((r) => r.textContent.includes('packageLists.wingetPackages'))?.innerText ?? ''")
    assert.match(line, /left out/)
    assert.match(line, /Example\.Old was replaced by Example\.New/)
    assert.doesNotMatch(line, /tool/)
  })
})

// A confirm step belongs to the plan it was opened on (visual-qa review of 2026-12-11): checking another
// scope reads another plan, so an open confirm step must close rather than send the new plan's digest.
test("checking another scope drops an open confirm step", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers, calls }) => {
    const WHOLE = "aaaa1111" + "3".repeat(56), SCOPED = "bbbb2222" + "4".repeat(56)
    const action = (target) => ({ actionId: target, adapterId: "files", operation: "configure", target, requires: "none" })
    answers.loadScopes = { status: "satisfied", scopes: [{ name: "build-image" }] }
    answers.loadPlan = (scope) => (scope === "build-image"
      ? { status: "needs-consent", plan: { digest: SCOPED, actions: [action("configs/shell/prompt.toml")] }, lines: [] }
      : { status: "needs-consent", plan: { digest: WHOLE, actions: [action("configs/shell/prompt.toml"), action("configs/editor/settings.json")] }, lines: [] })
    await open()
    await settled(b)
    assert.equal(await approve(b), "Approve aaaa1111")
    assert.ok(await b.waitFor("document.activeElement?.classList.contains('confirm-q')", 5000), "the confirm step did not open")
    await b.evaluate("document.querySelector('#ledger input[type=radio][value=build-image]').click(), true")
    assert.ok(await b.waitFor("document.querySelector('#ledger').innerText.includes('Limited to scope build-image')"))
    await settled(b)
    assert.equal(await b.evaluate("Boolean(document.querySelector('.confirm'))"), false, "the confirm step opened on the whole profile stayed open on the scope's plan")
    assert.ok(await b.evaluate(approval("Approve bbbb2222")), "the scope's plan has no approval of its own")
    assert.ok(!calls.includes("loadApply"))
  })
})

// While a scope's plan is read, the plan read before it must not be offered (visual-qa round 2, H12):
// its Approve would ask about the old plan's steps under the new scope and send the old digest.
test("while a scope's plan is read, nothing offers to approve the plan read before it", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers, calls }) => {
    const WHOLE = "aaaa1111" + "3".repeat(56), SCOPED = "bbbb2222" + "4".repeat(56)
    const action = (target) => ({ actionId: target, adapterId: "files", operation: "configure", target, requires: "none" })
    const held = gate()
    answers.loadScopes = { status: "satisfied", scopes: [{ name: "build-image" }] }
    answers.loadPlan = (scope) => (scope === "build-image"
      ? held.p.then(() => ({ status: "needs-consent", plan: { digest: SCOPED, actions: [action("configs/shell/prompt.toml")] }, lines: [] }))
      : { status: "needs-consent", plan: { digest: WHOLE, actions: [action("configs/shell/prompt.toml"), action("configs/editor/settings.json"), action("configs/notes/readme.md")] }, lines: [] })
    await open()
    await settled(b)
    assert.ok(await b.evaluate(approval("Approve aaaa1111")))
    await b.evaluate("document.querySelector('#ledger input[type=radio][value=build-image]').click(), true")
    assert.ok(await b.waitFor("document.querySelector('#ledger').innerText.includes('Limited to scope build-image')"))
    assert.equal(await b.evaluate("Boolean(document.querySelector('#ledger .approve button'))"), false, "the whole profile's Approve is offered while the scope's plan is read")
    assert.ok(!(await sheet(b)).includes("covers 3 steps"), "the sheet counts the whole profile's steps under the scope's command: " + (await sheet(b)))
    held.open()
    assert.ok(await b.waitFor(approval("Approve bbbb2222")), "the scope's own approval did not come")
    assert.ok(!calls.includes("loadApply"))
  })
})

// A scope checked after the server stopped shows that its plan could not be read (visual-qa round 3,
// H12), not a read that never ends: the plan read before was for another scope.
test("a scope checked after the server stopped says its plan could not be read", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers, server }) => {
    answers.loadScopes = { status: "satisfied", scopes: [{ name: "build-image" }] }
    await open()
    await settled(b)
    await server.close()
    await b.evaluate("document.querySelector('#ledger input[type=radio][value=build-image]').click(), true")
    assert.ok(await b.waitFor("document.querySelector('.banner')?.innerText.includes('agenv ui stopped at')"), await b.evaluate("document.body.innerText"))
    assert.ok(await b.waitFor("document.querySelector('#ledger').innerText.includes('could not be read')", 5000), "the ledger reads forever: " + (await ledger(b)))
  })
})

// Once the engine answers an approval, the step that sent it ends and the applied digest is not offered
// again (visual-qa round 3, H13), while the plan is read again behind the receipt.
test("a receipt ends the confirm step and offers no approval of the digest it applied", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers }) => {
    const held = gate()
    answers.saveApply = () => { answers.savePreview = () => held.p.then(() => matching); return { status: "changed", written: ["configs/sample.json"] } }
    await open("Save to profile")
    await settled(b)
    await approve(b)
    await b.waitFor("document.activeElement?.classList.contains('confirm-q')", 5000)
    await click(b, "Save 1 change")
    assert.ok(await b.waitFor("document.querySelector('.receipt')"), await sheet(b))
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(await b.evaluate("Boolean(document.querySelector('.confirm'))"), false, "the confirm step still runs after the receipt: " + (await ledger(b)))
    assert.ok(!(await sheet(b)).includes("Digest, not approved"), "the sheet offers the applied digest again: " + (await sheet(b)))
    assert.equal(await b.evaluate(approval("Approve 3f9a1c0e")), false, "the applied digest has an Approve again")
    held.open()
    assert.ok(await b.waitFor("document.querySelector('#ledger').innerText.includes('Nothing to save')"), await ledger(b))
    answers.saveApply = fakeEngine().answers.saveApply
    answers.savePreview = differs
  })
})
