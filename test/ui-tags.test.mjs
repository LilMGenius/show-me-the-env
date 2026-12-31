// The profile tags and the lines after a save on the local screen.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { differs, settled, sheet, skip, withScreen } from './helpers/ui-screen.mjs';

// The profile tags have one owner (docs/CONTRACT.md, Profile tags): the profile repository's push workflow
// runs agenv tags sync, which tags each pushed commit and keeps the newest snapshotTags.keep, and a save only
// commits and pushes. The screen draws agenv tags list as src/commands/tags.mjs answers it; every tag, commit
// and repository name here is invented.
const tagsList = (parts) => ({ status: "satisfied", dataRoot: "/profiles/sample", origin: "https://example.invalid/sample-profile.git", keep: 3, timeZone: "Asia/Seoul", timeZoneFrom: "profile", tags: [], retention: { prune: [], nextSync: [] }, sync: { create: [], rename: [], delete: [] }, old: [], others: [], lines: [], ...parts })
const tag = (name, c) => ({ name, commit: c.repeat(40), date: "2026-12-09T12:00:00+09:00", local: true, remote: true })
const tagFold = (b) => b.evaluate("document.querySelector('#history')?.innerText ?? ''")

test("the profile tags as agenv tags list reports them", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers }) => {
    const openTags = async (shown) => {
      await open()
      await settled(b)
      await b.evaluate("document.querySelector('#history > summary').click(), true")
      assert.ok(await b.waitFor("document.querySelector('#history').innerText.includes(" + JSON.stringify(shown) + ")"), await tagFold(b))
    }

    await t.test("a tag the next sync deletes is marked so, beside what the next sync tags and deletes", async () => {
      answers.tags = tagsList({
        tags: [tag("v26.1211.93000", "c"), tag("v26.1210.180000", "b"), tag("v26.1209.120000", "a")],
        retention: { prune: [], nextSync: ["v26.1209.120000"] },
        sync: { create: [{ name: "v26.1211.101500", commit: "d".repeat(40), date: "2026-12-11T10:15:00+09:00", local: true, remote: true }], rename: [], delete: [{ name: "v26.1209.120000", commit: "a".repeat(40), local: true, remote: true }] },
      })
      await openTags("v26.1209.120000")
      const rows = await b.evaluate("Object.fromEntries([...document.querySelectorAll('#history .rail li')].map((li) => [li.querySelector('.tag').textContent, li.innerText]))")
      assert.match(rows["v26.1209.120000"], /deleted by the next sync/)
      for (const kept of ["v26.1211.93000", "v26.1210.180000"]) assert.doesNotMatch(rows[kept], /deleted/, kept + " is marked")
      const fold = await tagFold(b)
      assert.match(fold, /next sync[^\n]*tags[^\n]*v26\.1211\.101500/)
      assert.match(fold, /next sync[^\n]*deletes[^\n]*v26\.1209\.120000/)
    })

    await t.test("a next sync that cannot be known says why, and marks no tag", async () => {
      const why = "what the next sync does is not known: it names no tag until the profile sets snapshotTags.timeZone"
      answers.tags = tagsList({ timeZone: "UTC", timeZoneFrom: "machine", tags: [tag("v26.1209.120000", "a")], retention: { prune: [], nextSync: null }, sync: null, syncBlocked: why })
      await openTags("v26.1209.120000")
      const fold = await tagFold(b)
      assert.ok(fold.includes("What the next sync does is not known: it names no tag until the profile sets snapshotTags.timeZone."), fold)
      assert.doesNotMatch(fold, /deleted by/)
      assert.doesNotMatch(fold, /named in UTC/, "the screen says tags are named in a zone the profile never set")
    })

    await t.test("with no tag yet, the screen names the tag workflow and says nothing of a save", async () => {
      answers.tags = tagsList({ sync: { create: [{ name: "v26.1211.101500", commit: "d".repeat(40), date: "2026-12-11T10:15:00+09:00", local: true, remote: true }], rename: [], delete: [] } })
      await openTags("Keeps the newest 3")
      const fold = await tagFold(b)
      assert.doesNotMatch(fold, /\bsave/i)
      assert.ok(fold.includes("agenv tags sync"), fold)
    })
  })
})

// After approval, a save writes, commits and pushes; the push workflow, not the save, tags the commit.
test("a save's After approval lines name the commit and the push, and no tag", { skip }, async (t) => {
  await withScreen(t, async ({ b, open, answers }) => {
    answers.savePreview = { ...differs, snapshot: { dataRoot: "/profiles/snapshot", repository: "sample-owner/sample-profile", visibility: "private", created: false } }
    await open("Save to profile")
    await settled(b)
    await b.evaluate("document.querySelector('#plan-details > summary').click(), true")
    const lines = await b.waitFor("(() => { const h = [...document.querySelectorAll('#plan-details h3')].find((x) => x.textContent === 'After approval'); return h ? [...h.nextElementSibling.querySelectorAll('li')].map((li) => li.textContent) : null })()")
    assert.ok(lines, "the plan details hold no After approval lines: " + (await sheet(b)))
    assert.ok(lines.some((l) => l.includes("push to sample-owner/sample-profile (private)")), lines.join(" | "))
    assert.deepEqual(lines.filter((l) => /\btag/i.test(l)), [], "an After approval line claims a tag")
  })
})
