import assert from "node:assert/strict"
import { test } from "node:test"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { whichAll } from "../src/adapters.mjs"
import { run } from "../src/runtime.mjs"

// Invoke-DesktopSession restarts the guest so its automatic sign-in takes effect. The restart call can lose its
// PowerShell Direct session as the guest goes down, so its error cannot fail the step; but when the guest then never
// signs in, that error is the cause and must reach the result. The function is taken from hyperv.ps1 by its syntax
// tree and run against stand-ins for the guest, so no virtual machine is needed.
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lab", "backends", "hyperv.ps1")
const windowsOnly = { skip: process.platform !== "win32" && "the lab backend is Windows PowerShell" }
const [POWERSHELL] = process.platform === "win32" ? await whichAll("powershell") : []

async function desktopSession({ restartError, comesBack, explorer }) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$e = $null",
    "$ast = [System.Management.Automation.Language.Parser]::ParseFile('" + SCRIPT.replaceAll("'", "''") + "', [ref]$null, [ref]$e)",
    "$fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Invoke-DesktopSession' }, $true)",
    ". ([scriptblock]::Create($fn.Extent.Text))",
    "$req = [pscustomobject]@{ name = 'fixture'; user = 'u'; password = 'p' }",
    "$script:clock = Get-Date '2026-01-01T00:00:00Z'",
    "function Get-Date { $script:clock = $script:clock.AddSeconds(100); $script:clock }",
    "function Start-Sleep {}",
    "function Log($m) {}",
    "function Get-GuestCredential { $null }",
    "function Wait-GuestReady { " + (comesBack ? "$true" : "$false") + " }",
    "function Invoke-Command { $sb = [string]($args | Where-Object { $_ -is [scriptblock] }); if ($sb -match 'shutdown') { " + (restartError ? "throw '" + restartError + "'" : "return") + " }; if ($sb -match 'explorer') { return " + explorer + " } }",
    "try { $r = Invoke-DesktopSession; 'returned ' + ($r | ConvertTo-Json -Compress) } catch { 'threw ' + $_.Exception.Message }",
  ].join("\n")
  const r = await run({ executable: POWERSHELL, args: ["-NoProfile", "-NonInteractive", "-Command", "-"], input: script, timeoutMs: 60_000 })
  assert.equal(r.exit, 0, r.stderr.text)
  return r.stdout.text.trim()
}

test("a restart that fails and leaves no desktop session reports the restart's error", windowsOnly, async () => {
  const out = await desktopSession({ restartError: "planted: access is denied", comesBack: true, explorer: 0 })
  assert.match(out, /^threw no desktop session appeared after sign-in/)
  assert.match(out, /planted: access is denied/)
})

test("a guest that never comes back after a failed restart reports the restart's error", windowsOnly, async () => {
  const out = await desktopSession({ restartError: "planted: the pipe is closed", comesBack: false, explorer: 0 })
  assert.match(out, /^threw guest did not come back/)
  assert.match(out, /planted: the pipe is closed/)
})

test("a restart whose session drops as the guest goes down still reaches the desktop", windowsOnly, async () => {
  assert.match(await desktopSession({ restartError: "planted: the pipe is closed", comesBack: true, explorer: 1 }), /^returned \{"desktop":true\}/)
  assert.match(await desktopSession({ restartError: null, comesBack: false, explorer: 0 }), /^threw guest did not come back after enabling its desktop session$/)
})
