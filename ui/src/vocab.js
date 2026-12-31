// The one place engine words become screen words: plan states, kinds of change, load operations,
// tool states and counts. Components read these and never spell an engine value themselves; a value
// this table does not know is shown as the engine wrote it.
const STATE = {
  "needs-consent": "Waiting for approval",
  satisfied: "Matches",
  changed: "Written",
  unavailable: "Cannot be read",
  failed: "Failed",
  conflict: "Conflict",
  unsupported: "Not possible here",
  "needs-restart": "Waiting for a restart",
  "needs-command": "Waiting for a command",
}
export const stateWord = (s) => STATE[s] ?? String(s)

// Each kind with its singular and plural, in the order the ledger groups them.
const KINDS = {
  file: ["file", "files"],
  pin: ["tool pin", "tool pins"],
  list: ["list entry", "list entries"],
  tool: ["tool", "tools"],
  skill: ["skill", "skills"],
  launcher: ["launcher", "launchers"],
  key: ["signing key", "signing keys"],
  plugin: ["plugin", "plugins"],
}
export const KIND_ORDER = Object.keys(KINDS)
export const count = (n, kind) => n + " " + (KINDS[kind] ?? [kind, kind])[n === 1 ? 0 : 1]
export const plural = (n, one, many) => n + " " + (n === 1 ? one : many)
export const groupTitle = (kind) => {
  const word = (KINDS[kind] ?? [kind, kind])[1]
  return word[0].toUpperCase() + word.slice(1)
}

// A load action's adapter names its kind; any adapter not listed here installs or sets up a tool.
const ADAPTER_KIND = { files: "file", lists: "list", "skill-copies": "skill", "desktop-launchers": "launcher", "signing-keys": "key", "retired-plugins": "plugin" }
export const loadKind = (adapterId) => ADAPTER_KIND[adapterId] ?? "tool"

export const OPERATION = { install: "install", update: "update", configure: "set up", uninstall: "remove", auth: "import" }
export const REQUIRES = { consent: "asks for your consent", unsupported: "unsupported on this platform" }

// Why a line stays out of the plan, as the save preview and the load plan report it.
export const OUTSIDE = {
  skipped: "not compared",
  login: "needs sign-in",
  conflict: "conflict",
  refused: "refused",
  failed: "failed",
  blocked: "blocked",
  derived: "made again here",
  left: "left to its tool",
  missing: "missing from the profile",
  unread: "could not be read",
  unsupported: "not possible here",
  separate: "applied by its own command",
}

// What is turned on and starts only after a restart, which is the person's to do.
export const restartSentence = (names) => "Restart Windows to finish " + names.join(", ") + ". agenv does not restart it."

// A tool as doctor found it on this machine.
export function toolHere(t, failure) {
  if (failure) return "could not be checked: " + failure
  if (!t) return null
  if (!t.installed) return "not installed"
  if (t.executable === true) return "runs " + (t.route?.version ?? "")
  if (t.executable === false) return "installed, does not run"
  return "installed, not run"
}

// Signing as doctor reports it: available, unavailable (required but cannot sign) or not checked.
export function signingWord(s) {
  if (!s) return null
  if (s.status === "available" || s.status === "satisfied") return "commit signing works"
  if (s.status === "unavailable") return "commit signing is required and cannot sign: " + s.reason
  return "commit signing not checked" + (s.reason ? ": " + s.reason : "")
}

export const FOLLOW = {
  "update-available": "Update available",
  current: "Following, up to date",
  stopped: "Adopted, not following",
  unreadable: "Revision unreadable",
}
export const POLICY = { review: "Review each update", "compatible-auto": "Apply compatible updates" }
export const DRAFT = { pending: "Not sent", submitted: "Sent", withdrawn: "Withdrawn" }
