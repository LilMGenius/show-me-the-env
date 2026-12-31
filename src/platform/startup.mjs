// Stable scheduled and service entrypoints. The registered entry (a Task Scheduler task, a systemd
// user unit, a launchd agent) always names one owned shim that never moves; the shim reads a
// pointer file at launch time and starts that version, so an upgrade changes only the pointer and
// the next launch, never the registration. Every registered name carries the agenv- prefix
// (Arcadea 74f646e), a pointer left on a removed version is repointed to the newest version that
// still has its executable (Arcadea 3953190), and stopping ends only the processes the owned entry
// started: another session running the same program is a conflict, never killed.
// Functions return argument arrays rather than running them, so the same definitions run on this
// machine through the runtime or inside a lab guest.
import path from "node:path"

export const PREFIX = "agenv-"

// A program in System32 of the machine env describes, which need not have Windows on drive C.
export function windowsProgram(env, ...parts) {
  const value = (name) => Object.entries(env).find(([k, v]) => v && k.toUpperCase() === name)?.[1]
  const root = value("SYSTEMROOT") ?? value("WINDIR")
  if (!root) throw new Error("neither SystemRoot nor windir is set, so the Windows system folder that holds " + parts.at(-1) + " is unknown")
  return path.win32.join(root, "System32", ...parts)
}

export function ownedName(id) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error("startup id must be plain lowercase words joined by hyphens: " + id)
  return PREFIX + id
}

function assertOwned(name) {
  if (typeof name !== "string" || !name.startsWith(PREFIX) || !/^[a-z0-9-]+$/.test(name)) throw new Error("registered names carry the agenv- prefix: " + name)
}

export function layout({ root, name, platform }) {
  assertOwned(name)
  const p = platform === "win32" ? path.win32 : path.posix
  return {
    root,
    versionsDir: p.join(root, "versions"),
    pointer: p.join(root, "versions", "current"),
    shim: p.join(root, platform === "win32" ? name + ".cmd" : name),
    executable: platform === "win32" ? "app.cmd" : "app",
    definitionFile: p.join(root, name + (platform === "win32" ? ".xml" : platform === "linux" ? ".service" : ".plist")),
  }
}

const ownerFlag = (name) => "--agenv-owner " + name

export function shimText(platform, l, name) {
  assertOwned(name)
  if (platform === "win32") {
    return [
      "@echo off",
      "setlocal",
      'set /p AGENV_VERSION=<"' + l.pointer + '"',
      'if not exist "' + l.versionsDir + '\\%AGENV_VERSION%\\' + l.executable + '" exit /b 9',
      '"%ComSpec%" /d /c ""' + l.versionsDir + '\\%AGENV_VERSION%\\' + l.executable + '" ' + ownerFlag(name) + '"',
      "",
    ].join("\r\n")
  }
  return [
    "#!/bin/sh",
    'v=$(cat "' + l.pointer + '") || exit 9',
    '[ -x "' + l.versionsDir + '/$v/' + l.executable + '" ] || exit 9',
    'exec /bin/sh "' + l.versionsDir + '/$v/' + l.executable + '" ' + ownerFlag(name),
    "",
  ].join("\n")
}

const xmlEscape = (s) => String(s).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c])

// A hidden, current-user logon task in the XML schtasks /Create /XML reads. user (DOMAIN\name) binds
// the trigger and principal to the person registering it, so no administrator right is needed.
// restart adds the failure-restart policy ({ count, interval }); without it the task runs once.
export function logonTaskXml({ name, user, description, command, args, restart, runOnBattery = true, executionTimeLimit = "PT0S" }) {
  assertOwned(name)
  const who = user ? "<UserId>" + xmlEscape(user) + "</UserId>" : ""
  const settings = [
    restart ? "<RestartOnFailure><Interval>" + xmlEscape(restart.interval) + "</Interval><Count>" + Number(restart.count) + "</Count></RestartOnFailure>" : "",
    "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>",
    "<DisallowStartIfOnBatteries>" + !runOnBattery + "</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>" + !runOnBattery + "</StopIfGoingOnBatteries>",
    restart ? "<StartWhenAvailable>true</StartWhenAvailable>" : "",
    "<ExecutionTimeLimit>" + xmlEscape(executionTimeLimit) + "</ExecutionTimeLimit><Hidden>true</Hidden><Enabled>true</Enabled>",
  ].join("")
  const text = [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    "  <RegistrationInfo><Description>" + xmlEscape(description ?? name + ", registered by agenv") + "</Description></RegistrationInfo>",
    "  <Triggers><LogonTrigger><Enabled>true</Enabled>" + who + "</LogonTrigger></Triggers>",
    '  <Principals><Principal id="Author">' + who + "<LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>",
    "  <Settings>" + settings + "</Settings>",
    '  <Actions Context="Author"><Exec><Command>' + xmlEscape(command) + "</Command><Arguments>" + xmlEscape(args) + "</Arguments></Exec></Actions>",
    "</Task>",
    "",
  ].join("\r\n")
  return { kind: "task-xml", text, bytes: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]) }
}

export function windowsTaskAction(shim) {
  return { execute: "%SystemRoot%\\System32\\conhost.exe", arguments: '--headless %SystemRoot%\\System32\\cmd.exe /d /c "' + shim + '"' }
}

export function definition(platform, { name, shim, user, restart = false }) {
  assertOwned(name)
  if (platform === "win32") {
    const who = user ? "<UserId>" + xmlEscape(user) + "</UserId>" : ""
    const recovery = restart ? "<RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure>" : ""
    const action = windowsTaskAction(shim)
    const text = [
      '<?xml version="1.0" encoding="UTF-16"?>',
      '<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
      "  <RegistrationInfo><Description>" + xmlEscape(name) + ", registered by agenv</Description></RegistrationInfo>",
      "  <Triggers><LogonTrigger><Enabled>true</Enabled>" + who + "</LogonTrigger></Triggers>",
      '  <Principals><Principal id="Author">' + who + "<LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>",
      "  <Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><ExecutionTimeLimit>PT0S</ExecutionTimeLimit><Hidden>true</Hidden><Enabled>true</Enabled>" + recovery + "</Settings>",
      '  <Actions Context="Author"><Exec><Command>' + xmlEscape(action.execute) + '</Command><Arguments>' + xmlEscape(action.arguments) + '</Arguments></Exec></Actions>',
      "</Task>",
      "",
    ].join("\r\n")
    return { kind: "task-xml", text, bytes: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]) }
  }
  if (platform === "linux") {
    // The same three restarts a minute apart as the Windows task; without a start limit systemd would go on for good.
    const limit = restart ? ["StartLimitIntervalSec=600", "StartLimitBurst=4"] : []
    const text = ["[Unit]", "Description=" + name + ", registered by agenv", ...limit, "", "[Service]", "Type=simple", "ExecStart=/bin/sh " + shim, ...(restart ? ["Restart=on-failure", "RestartSec=60"] : ["Restart=no"]), "", "[Install]", "WantedBy=default.target", ""].join("\n")
    return { kind: "systemd-unit", text, bytes: Buffer.from(text) }
  }
  if (platform === "darwin") {
    const text = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      "<dict>",
      "  <key>Label</key><string>" + xmlEscape(name) + "</string>",
      "  <key>ProgramArguments</key><array><string>/bin/sh</string><string>" + xmlEscape(shim) + "</string></array>",
      "  <key>RunAtLoad</key><true/>",
      "</dict>",
      "</plist>",
      "",
    ].join("\n")
    return { kind: "launchd-plist", text, bytes: Buffer.from(text) }
  }
  throw new Error("no startup definition for " + platform)
}

// Registration, start, stop, query and removal through each platform's own service manager, so
// the manager parses the generated definition (schtasks /XML, systemd-analyze verify).
export function commands(platform, { name, file }, env = process.env) {
  assertOwned(name)
  if (platform === "win32") {
    const schtasks = windowsProgram(env, "schtasks.exe")
    return {
      register: [schtasks, "/Create", "/TN", name, "/XML", file, "/F"],
      start: [schtasks, "/Run", "/TN", name],
      stop: [schtasks, "/End", "/TN", name],
      query: [schtasks, "/Query", "/TN", name, "/XML"],
      unregister: [schtasks, "/Delete", "/TN", name, "/F"],
      registered: windowsQuery("Get-ScheduledTask | Where-Object { $_.TaskPath -eq '\\' -and $_.TaskName -eq '" + name + "' } | ForEach-Object { "
        + "$on = $_.State -ne 'Disabled' -and @($_.Triggers | Where-Object { $_.Enabled -and $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' }).Count -gt 0; "
        + "@($_.Actions | ForEach-Object { [string]$_.Execute + ' ' + $_.Arguments }) -join ' & '; if ($on) { 'enabled' } else { 'disabled' } }", env),
    }
  }
  if (platform === "linux") {
    const unit = "\"$HOME/.config/systemd/user/" + name + ".service\""
    return {
      register: ["/bin/sh", "-c", "mkdir -p \"$HOME/.config/systemd/user\" && cp '" + file + "' " + unit + " && systemd-analyze --user verify " + unit + " && systemctl --user daemon-reload && systemctl --user enable " + name + ".service"],
      start: ["systemctl", "--user", "start", name + ".service"],
      stop: ["systemctl", "--user", "stop", name + ".service"],
      query: ["systemctl", "--user", "cat", name + ".service"],
      unregister: ["/bin/sh", "-c", "systemctl --user disable " + name + ".service; rm -f " + unit + " && systemctl --user daemon-reload"],
      registered: ["/bin/sh", "-c", "if [ -e " + unit + " ]; then sed -n 's/^ExecStart=//p' " + unit + "; systemctl --user is-enabled " + name + ".service || true; fi"],
    }
  }
  if (platform === "darwin") {
    const plist = "\"$HOME/Library/LaunchAgents/" + name + ".plist\""
    const target = "gui/$(id -u)"
    return {
      register: ["/bin/sh", "-c", "mkdir -p \"$HOME/Library/LaunchAgents\" && cp '" + file + "' " + plist + " && plutil -lint " + plist + " && { launchctl bootout " + target + "/" + name + " 2>/dev/null; launchctl bootstrap " + target + " " + plist + "; }"],
      start: ["/bin/sh", "-c", "launchctl kickstart " + target + "/" + name],
      stop: ["/bin/sh", "-c", "launchctl kill TERM " + target + "/" + name],
      query: ["/bin/sh", "-c", "launchctl print " + target + "/" + name],
      unregister: ["/bin/sh", "-c", "launchctl bootout " + target + "/" + name + "; rm -f " + plist],
    }
  }
  throw new Error("no service manager commands for " + platform)
}

// A Windows PowerShell read whose failure is exit 1 with its reason in plain text on stderr, never an
// empty answer. A caller lists the whole folder or table and filters it, so nothing found and a refused
// read stay distinct. A process without a console cannot set its output encoding and keeps the default.
export function windowsQuery(script, env = process.env) {
  const text = "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; try { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) } catch { }\n"
    + "try {\n" + script + "\n} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }"
  return [windowsProgram(env, "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(text, "utf16le").toString("base64")]
}

// The registered entry as commands().registered prints it, or null when there is none: starts is the
// command it runs, ours whether that is the shim of layout l, and enabled whether it runs at the next sign-in.
export function parseRegistration(platform, stdout, l) {
  const [starts, state] = String(stdout).trim().split(/\r?\n/)
  if (!starts) return null
  const action = windowsTaskAction(l.shim)
  const own = platform === "win32" ? action.execute + " " + action.arguments : "/bin/sh " + l.shim
  return { starts, ours: starts === own, enabled: state === "enabled" }
}

// args is null where Windows hides the command line, as it does for a process with more rights than the reader.
export function processListCommand(platform, env = process.env) {
  if (platform === "win32") {
    return windowsQuery("Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = $_.Name; args = $_.CommandLine } } | ConvertTo-Json -Compress", env)
  }
  return ["/bin/ps", "-eo", "pid=,ppid=,args="]
}

export function parseProcessList(platform, stdout) {
  // The reader is a process itself, so a list with nothing in it was not read.
  if (!String(stdout).trim()) throw new Error("the process list came back empty")
  if (platform === "win32") return [].concat(JSON.parse(stdout))
  return String(stdout).trim().split("\n").filter(Boolean).map((l) => {
    const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)
    return { pid: Number(m[1]), ppid: Number(m[2]), args: m[3] }
  })
}

// Owned: a process whose command line carries the entry's owner flag, and everything below it.
// External: any other process running something from the owned versions directory.
// Unreadable: a process of the program's own image name whose command line is hidden, so it may be either.
export function ownedProcesses(procs, { name, versionsDir, image }) {
  const has = (args, needle) => String(args ?? "").toLowerCase().includes(needle.toLowerCase())
  const owned = new Set(procs.filter((p) => has(p.args, ownerFlag(name))).map((p) => p.pid))
  let grew = true
  while (grew) {
    grew = false
    for (const p of procs) if (!owned.has(p.pid) && owned.has(p.ppid)) { owned.add(p.pid); grew = true }
  }
  const external = procs.filter((p) => !owned.has(p.pid) && has(p.args, versionsDir)).map((p) => p.pid)
  const unreadable = procs.filter((p) => image && !owned.has(p.pid) && p.args === null && p.name.toLowerCase() === image.toLowerCase()).map((p) => p.pid)
  return { owned: [...owned], external, unreadable }
}

export function killCommand(platform, pids, env = process.env) {
  if (platform === "win32") return [windowsProgram(env, "taskkill.exe"), "/F", "/T", ...pids.flatMap((p) => ["/PID", String(p)])]
  return ["/bin/kill", "-9", ...pids.map(String)]
}

export function classifyStop({ ownedAfter, external, unreadable = [] }) {
  if (ownedAfter.length) return { status: "failed", reason: "owned processes outlived the stop", ownedAfter }
  if (unreadable.length) return { status: "failed", reason: "pid " + unreadable.join(", ") + " runs this program with its command line hidden from this terminal, so whether agenv started it is unknown; run the same command from an elevated terminal", unreadable }
  if (external.length) return { status: "conflict", reason: "another session runs this program; it was left running", external }
  return { status: "satisfied" }
}

const versionKey = (v) => v.split(".").map((n) => Number(n) || 0)
const newer = (a, b) => {
  const x = versionKey(a)
  const y = versionKey(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0)
  return 0
}

export function reconcileVersion({ current, versions }) {
  if (versions.some((v) => v.version === current && v.executable)) return { status: "satisfied", current }
  const usable = versions.filter((v) => v.executable).sort((a, b) => newer(b.version, a.version))
  if (!usable.length) return { status: "failed", reason: "no installed version has its executable", current }
  return { status: "changed", current: usable[0].version, repointedFrom: current }
}
