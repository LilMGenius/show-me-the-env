// The UI's view of the engine: the same command functions the CLI calls, with the same roots and
// flags, so a button and its CLI command share one plan, one digest and one result. Reads never
// pass --approve; a change passes the digest the page was shown, and the command refuses it unless
// it equals the digest of the preview it computes now.
import { existsSync, readFileSync, realpathSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { doctor } from "../commands/doctor.mjs"
import { init } from "../commands/init.mjs"
import { load, loadScopes } from "../commands/load.mjs"
import { save } from "../commands/save.mjs"
import { tags } from "../commands/tags.mjs"
import { adopt, follow } from "../commands/adopt.mjs"
import { catalogView } from "../commands/catalog.mjs"
import { APPLICATION_ROOT } from "../commands/context.mjs"
import { builtinRegistry, loadSupport } from "../inventory.mjs"
import { CATALOG_ROOT, CatalogError, loadCatalog } from "../profiles/catalog.mjs"
import { followStatus, readAdoption } from "../profiles/follow.mjs"
import { snapshotDefaults } from "../profiles/snapshot.mjs"
import { contribute } from "../commands/contribute.mjs"
import { listDrafts, readDraft } from "../contribute.mjs"

// What the header shows, fixed when agenv ui starts: this machine, the profile the commands read
// (--data-root, else AGENV_DATA_ROOT, as profileRoot picks it) and whether it is the snapshot
// repository a save without --data-root commits into, the state folder, secrets and the version.
// The profile a window works on: --data-root, else AGENV_DATA_ROOT, else none chosen.
export const sessionDataRoot = (values, m) => {
  const chosen = values["data-root"] ?? m.env.AGENV_DATA_ROOT
  return chosen ? path.resolve(chosen) : null
}

function sessionFacts(values, m) {
  const dataRoot = sessionDataRoot(values, m)
  const snapshotRoot = snapshotDefaults(m.home).localPath
  const real = (p) => (existsSync(p) ? realpathSync(p) : p)
  return {
    machine: os.hostname(),
    dataRoot,
    snapshotRoot,
    isSnapshot: dataRoot !== null && real(dataRoot) === real(snapshotRoot),
    stateRoot: m.stateRoot,
    includeSecrets: Boolean(values["include-secrets"]),
    platform: m.platform,
    version: JSON.parse(readFileSync(path.join(APPLICATION_ROOT, "package.json"), "utf8")).version,
  }
}

export function createEngine(values, m) {
  const base = { "data-root": values["data-root"], "state-root": values["state-root"], "include-secrets": values["include-secrets"], jobs: values.jobs }
  const session = sessionFacts(values, m)
  // An error the command reports with an exit code (no profile, an unusable profile) is a state the
  // page shows, exactly as bin/agenv.mjs prints it; anything else is a server failure.
  const guarded = async (fn) => {
    try { return await fn() } catch (e) {
      if (e.exitCode !== undefined) return { status: "unavailable", exitCode: e.exitCode, error: e.message, lines: [e.message] }
      throw e
    }
  }
  return {
    // The facts agenv ui started with, answered at once and apart from doctor, so the header stands
    // before doctor's slower answer and holds even when doctor cannot run.
    session: async () => ({ status: "satisfied", session }),
    status: () => guarded(() => doctor({ "data-root": base["data-root"] }, m)),
    // init without a data root only reads; with one it would create a profile.
    recommendations: () => guarded(() => init({}, m)),
    savePreview: () => guarded(() => save(base, m)),
    saveApply: ({ digest }) => guarded(() => save({ ...base, approve: digest }, m)),
    // A scope limits the plan and its approval alike, as agenv load --scope does.
    loadPlan: (scope) => guarded(() => load(scope === undefined ? base : { ...base, scope }, m)),
    loadApply: ({ digest, scope }) => guarded(() => load({ ...base, ...(scope === undefined ? {} : { scope }), approve: digest }, m)),
    // The scopes a load may be limited to, each checked as agenv load --scope checks it.
    loadScopes: () => guarded(() => loadScopes(base, m)),
    // agenv tags list: the profile repository's commit tags, where each lives, what prune deletes and what
    // the next sync tags, renames and deletes. create (at the profile's HEAD, as agenv tags create without
    // --commit) and prune each preview with a digest and act only on that digest, as save does.
    tags: () => guarded(() => tags({ "data-root": base["data-root"] }, { ...m, args: ["list"] })),
    tagsCreatePlan: () => guarded(() => tags({ "data-root": base["data-root"] }, { ...m, args: ["create"] })),
    tagsCreateApply: ({ digest }) => guarded(() => tags({ "data-root": base["data-root"], approve: digest }, { ...m, args: ["create"] })),
    tagsPrunePlan: () => guarded(() => tags({ "data-root": base["data-root"] }, { ...m, args: ["prune"] })),
    tagsPruneApply: ({ digest }) => guarded(() => tags({ "data-root": base["data-root"], approve: digest }, { ...m, args: ["prune"] })),
    catalog: () => guarded(async () => {
      try {
        const root = m.catalogRoot ?? CATALOG_ROOT
        const entries = loadCatalog({ registry: await builtinRegistry(), support: loadSupport(), root })
        return { status: "satisfied", entries: entries.map((e) => ({ ...catalogView(e, m), adoption: adoptionState(readAdoption(m.stateRoot, e.id)), follow: followState(m.stateRoot, root, e) })) }
      } catch (e) {
        if (e instanceof CatalogError) return { status: "failed", problems: e.problems, lines: e.problems.map((p) => p.entry + ": " + p.code + " - " + p.detail) }
        throw e
      }
    }),
    adoptPlan: (profile) => guarded(() => adopt({ profile }, m)),
    adoptApply: ({ profile, digest }) => guarded(() => adopt({ profile, approve: digest }, m)),
    // agenv follow without --approve: shows an update, and applies it only under compatible-auto when it asks for nothing new.
    followCheck: ({ profile }) => guarded(() => follow({ profile }, m)),
    followApply: ({ profile, digest }) => guarded(() => follow({ profile, approve: digest }, m)),
    followSettings: ({ profile, stop, policy }) => guarded(() => follow({ profile, ...(stop ? { stop: true } : { policy }) }, m)),
    // Drafts agenv contribute wrote, each with the redacted text that would be sent.
    contributions: async () => ({ drafts: listDrafts(m.stateRoot).map((d) => readDraft(m.stateRoot, d.id)).filter(Boolean) }),
    // The only path that sends: agenv contribute --send with the preview the page showed, through the person's gh.
    contributeSend: ({ id, digest }) => guarded(() => contribute({ send: id, approve: digest }, m)),
    contributeWithdraw: ({ id }) => guarded(() => contribute({ withdraw: id }, m)),
    journal: async () => ({ runs: existsSync(path.join(m.stateRoot, "journal")) ? runs(m.journal().operations()) : [] }),
  }
}

// followStatus reads only; a revision whose bytes no longer match its digest is shown as such.
function followState(stateRoot, root, entry) {
  try { const { adoption, ...s } = followStatus({ stateRoot, root, entry }); return s } catch (e) { return { status: "unreadable", reason: e.code ?? e.message } }
}

const adoptionState = (a) => (a ? { revision: a.revision, following: a.following, policy: a.policy, overrides: a.overrides, verification: a.verification } : null)

// One row per run, newest first: what it wrote, what finished and what was rolled back.
export function runs(operations) {
  const byRun = new Map()
  for (const op of operations) {
    if (!op.runId) continue
    const r = byRun.get(op.runId) ?? { runId: op.runId, startedAt: op.at, endedAt: op.at, writes: 0, completed: 0, rolledBack: 0, conflicts: 0, resources: [] }
    r.endedAt = op.at
    if (op.type === "intent") { r.writes++; r.resources.push(op.resourceKey) }
    else if (op.type === "receipt") r.completed++
    else if (op.type === "rollback") { if (op.status === "conflict") r.conflicts++; else r.rolledBack++ }
    byRun.set(op.runId, r)
  }
  return [...byRun.values()].sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
}
