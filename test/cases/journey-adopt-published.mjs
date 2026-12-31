// The product's first journey: a person picks the environment agenv ships, approves its plan and follows it. The real CLI
// runs from a copy of the committed package on a disposable home, with the shipped profile and the real hook repair;
// every other tool is a stand-in whose install writes only inside that home (test/fixtures/standin-tools.mjs), so no
// package manager, scheduled task or real host is reached. The copy then publishes a newer revision, and follow shows and
// applies it. failure pins a hook repair newer than the agenv that runs, which must stay blocked and leave no adoption.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import path from "node:path"
import { ROOT } from "../helpers/harness.mjs"
import { stageSource } from "./journey-follow-conflict.mjs"

export const name = "journey-adopt-published"
export const tier = "F"

const json = (t) => { try { return JSON.parse(t) } catch { return null } }
const shipped = JSON.parse(readFileSync(path.join(ROOT, "profiles", "index.json"), "utf8")).profiles[0]

// Republishes the shipped profile in the copy with one tool at another version: node publish.mjs <tool> <version>.
const PUBLISH = [
  "import fs from 'node:fs'",
  "import { loadSupport } from './src/inventory.mjs'",
  "import { indexEntry } from './src/profiles/catalog.mjs'",
  "import { profileBytes } from './src/profiles/export.mjs'",
  "const [tool, version] = process.argv.slice(2)",
  "const index = JSON.parse(fs.readFileSync('profiles/index.json', 'utf8')), rel = index.profiles[0].path",
  "const p = JSON.parse(fs.readFileSync('profiles/' + rel, 'utf8'))",
  "p.tools.find((t) => t.id === tool).version = version",
  "const bytes = Buffer.from(profileBytes(p))",
  "fs.writeFileSync('profiles/' + rel, bytes)",
  "index.profiles[0] = indexEntry({ profile: p, bytes, rel, creatorApproved: true, support: loadSupport() })",
  "fs.writeFileSync('profiles/index.json', JSON.stringify(index))",
].join("\n")

// Each tool's module keeps its other exports and registers stand-ins in place of its adapters.
function standIn(app, ids) {
  const real = ids.filter((id) => id !== "hook-repair" && existsSync(path.join(app, "adapters", id)))
  for (const folder of real) {
    const dir = path.join(app, "adapters", folder)
    renameSync(path.join(dir, "adapter.mjs"), path.join(dir, "shipped.mjs"))
    writeFileSync(path.join(dir, "adapter.mjs"), "export * from './shipped.mjs'\nimport { adapters as shipped } from './shipped.mjs'\nimport { standInTool } from '../../test/fixtures/standin-tools.mjs'\nexport const adapters = shipped.map((a) => standInTool(a.id))\n")
  }
  return real
}

async function journey(ctx, { tooNew }) {
  if (process.platform !== "win32") return ctx.inconclusive("the shipped environment and its hook repair are for Windows")
  const app = await stageSource(ctx, ["profiles", "hook-dispatch", "test/fixtures"])
  writeFileSync(path.join(app, "publish.mjs"), PUBLISH)
  const ids = JSON.parse(readFileSync(path.join(app, "profiles", shipped.path), "utf8")).tools.map((t) => t.id)
  const replaced = standIn(app, ids)
  const bin = path.join(ctx.home, "bin")
  mkdirSync(bin, { recursive: true })
  const base = Object.fromEntries(Object.entries(ctx.env()).filter(([k]) => !/^(path|claude_config_dir|codex_home|agenv_.*)$/i.test(k)))
  const env = { ...base, PATH: bin + path.delimiter + path.dirname(process.execPath), FAKE_HOME: ctx.home, FAKE_LOG: path.join(ctx.home, "calls.log") }
  const node = async (argv) => { const r = await ctx.run(process.execPath, argv, { env, cwd: app, expectExit: "any", timeoutMs: 300_000 }); return { exit: r.record.exit, json: json(r.stdout.toString("utf8").trim()) } }
  const agenv = (...args) => node([path.join(app, "bin", "agenv.mjs"), ...args, "--json"])
  if (tooNew) await node(["publish.mjs", "hook-repair", "9999.0.0"])

  const plan = await agenv("adopt", "--profile", shipped.id)
  ctx.check("plan-has-no-blocked-line", plan.exit === 3 && plan.json?.plan?.actions?.length > replaced.length && !plan.json.plan.actions.some((a) => a.includes("(blocked")), { exit: plan.exit, standIns: replaced, actions: plan.json?.plan?.actions })
  const done = await agenv("adopt", "--profile", shipped.id, "--approve", plan.json?.plan?.digest ?? "none")
  ctx.check("approved-adoption-exits-0", done.exit === 0 && done.json?.results?.every((r) => r.status === "changed"), { exit: done.exit, results: done.json?.results })
  ctx.check("adoption-is-recorded", Boolean(done.json?.adoption) && done.json.adoption.following === true, { adoption: done.json?.adoption?.revision ?? null })
  const calls = existsSync(env.FAKE_LOG) ? readFileSync(env.FAKE_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l).join(" ")) : []
  ctx.check("hook-repair-registered-with-both-hosts", ["claude plugin install agenv@show-me-the-env", "codex plugin add agenv@show-me-the-env"].every((c) => calls.includes(c)), { calls })
  const current = await agenv("follow", "--profile", shipped.id)
  ctx.check("follow-answers-for-it", current.exit === 0 && current.json?.follow?.status === "current", { exit: current.exit, status: current.json?.follow?.status ?? null })

  await node(["publish.mjs", "opencodex", "9999.0.0"])
  const news = await agenv("follow", "--profile", shipped.id)
  const applied = await agenv("follow", "--profile", shipped.id, "--approve", news.json?.plan?.digest ?? "none")
  ctx.check("follow-brings-a-newer-revision", news.exit === 3 && news.json?.follow?.diff?.tools?.changed?.[0]?.id === "opencodex" && applied.exit === 0 && applied.json?.adoption?.revision?.digest === news.json?.follow?.to?.digest, { shown: news.exit, changed: news.json?.follow?.diff?.tools?.changed, applied: applied.exit })
}

export async function happy(ctx) { await journey(ctx, { tooNew: false }) }

export async function failure(ctx) {
  ctx.expectFail(["adoption-is-recorded", "approved-adoption-exits-0", "follow-answers-for-it", "follow-brings-a-newer-revision", "hook-repair-registered-with-both-hosts", "plan-has-no-blocked-line"])
  await journey(ctx, { tooNew: true })
}
