import assert from "node:assert/strict"
import { test } from "node:test"
import { classifyStop, commands, definition, killCommand, ownedName, ownedProcesses, parseProcessList, processListCommand, reconcileVersion } from "../src/platform/startup.mjs"

test("every registered name carries the agenv- prefix and nothing else is accepted", () => {
  assert.equal(ownedName("cli-proxy-api"), "agenv-cli-proxy-api")
  assert.throws(() => ownedName("Cli Proxy"), /plain/)
  assert.throws(() => definition("win32", { name: "UnrelatedTask", shim: "C:\\x\\shim.cmd" }), /agenv-/)
})

test("a pointer naming a removed version is repointed to the newest existing executable", () => {
  const r = reconcileVersion({ current: "3.0.0", versions: [{ version: "1.0.0", executable: true }, { version: "2.10.0", executable: true }, { version: "2.9.0", executable: true }, { version: "3.0.0", executable: false }] })
  assert.deepEqual([r.status, r.current, r.repointedFrom], ["changed", "2.10.0", "3.0.0"])
  assert.equal(reconcileVersion({ current: "1.0.0", versions: [{ version: "1.0.0", executable: true }] }).status, "satisfied")
  assert.equal(reconcileVersion({ current: "1.0.0", versions: [{ version: "1.0.0", executable: false }] }).status, "failed")
})

test("generated definitions name the stable shim, never a version directory", () => {
  const xml = definition("win32", { name: "agenv-qa", shim: "C:\\agenv\\agenv-qa.cmd" }).text
  assert.match(xml, /<Hidden>true<\/Hidden>/)
  assert.match(xml, /conhost\.exe/)
  assert.match(xml, /agenv-qa\.cmd/)
  const unit = definition("linux", { name: "agenv-qa", shim: "/opt/agenv/agenv-qa" }).text
  assert.match(unit, /^ExecStart=\/bin\/sh \/opt\/agenv\/agenv-qa$/m)
  assert.match(definition("darwin", { name: "agenv-qa", shim: "/opt/agenv/agenv-qa" }).text, /<string>agenv-qa<\/string>/)
})

test("processes started by the owned entry are told apart from an external session of the same program", () => {
  const procs = [
    { pid: 10, ppid: 1, args: "cmd /c C:\\agenv\\versions\\1.0.0\\app.cmd --agenv-owner agenv-qa" },
    { pid: 11, ppid: 10, args: "ping -n 600 127.0.0.1" },
    { pid: 20, ppid: 1, args: "cmd /c C:\\agenv\\versions\\1.0.0\\app.cmd" },
    { pid: 30, ppid: 1, args: "notepad.exe" },
  ]
  const r = ownedProcesses(procs, { name: "agenv-qa", versionsDir: "C:\\agenv\\versions" })
  assert.deepEqual(r.owned.sort(), [10, 11])
  assert.deepEqual(r.external, [20])
})

test("stopping with an external session alive is a conflict that leaves it running", () => {
  assert.equal(classifyStop({ ownedAfter: [], external: [20] }).status, "conflict")
  assert.equal(classifyStop({ ownedAfter: [], external: [] }).status, "satisfied")
  assert.equal(classifyStop({ ownedAfter: [11], external: [] }).status, "failed")
})

test("an instance whose command line Windows hides is no proof that the program stopped", () => {
  const hidden = JSON.stringify([
    { pid: 4, ppid: 0, name: "System", args: null },
    { pid: 40, ppid: 4, name: "Example-Proxy.exe", args: null },
    { pid: 50, ppid: 1, name: "powershell.exe", args: "powershell.exe -NoProfile" },
  ])
  const r = ownedProcesses(parseProcessList("win32", hidden), { name: "agenv-qa", versionsDir: "C:\\agenv\\versions", image: "example-proxy.exe" })
  assert.deepEqual(r, { owned: [], external: [], unreadable: [40] })
  const verdict = classifyStop({ ownedAfter: r.owned, ...r })
  assert.equal(verdict.status, "failed")
  assert.match(verdict.reason, /40/)
})

test("a process list with nothing in it is a failed read, since the reader is a process too", () => {
  for (const platform of ["win32", "linux"]) assert.throws(() => parseProcessList(platform, "\n"), /empty/, platform)
})

test("Windows programs come from the folder Windows is installed in, and an unknown one is an error", () => {
  const env = { SYSTEMROOT: "E:\\Windows" }
  const argvs = (e) => [...Object.values(commands("win32", { name: "agenv-qa", file: "x.xml" }, e)), processListCommand("win32", e), killCommand("win32", [7], e)]
  for (const [program] of argvs(env)) assert.match(program, /^E:\\Windows\\System32\\/)
  assert.throws(() => argvs({}), /SystemRoot/)
})
