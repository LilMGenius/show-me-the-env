// Keeps the gpg-agent that commits are signed with outside every session, and says when it is not.
//
// The agent holds the passphrase a person typed, and the first commit after a start of the PC starts it. Codex 0.180.0 puts each MCP
// server in a job object that ends everything in it when it closes, so an agent first started by a commit through LazyCodex's git_bash
// ended with that session, or with that server's connection, and the passphrase with it: three times on 2026-12-25 (CASE-55).
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const powershell = () => join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const quote = (text) => "'" + String(text).replaceAll("'", "''") + "'";
const run = (file, args, env) => execFileSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 20_000, env }).trim();
const ask = (script, timeout = 60_000) => new Promise((done, fail) => {
  const command = '$ErrorActionPreference = "Stop"; $ProgressPreference = "SilentlyContinue"; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ' + script;
  execFile(powershell(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 8 << 20 },
    (error, stdout, stderr) => (error ? fail(new Error((stderr || error.message).trim().split(/\r?\n/)[0])) : done(stdout.trim())));
});

// The gpgconf beside the gpg git signs with, the home its agent serves and the programs that home needs; null when git signs nothing
// with gpg here.
export function signingHome(env = process.env) {
  const git = (key) => { try { return run('git', ['config', '--global', '--get', key], env); } catch { return ''; } };
  if (process.platform !== 'win32' || git('commit.gpgsign') !== 'true' || !['', 'openpgp'].includes(git('gpg.format'))) return null;
  const named = git('gpg.program');
  // Without a name git runs the gpg it ships, <git>/usr/bin beside <git>/mingw64/libexec/git-core.
  const gpgconf = named ? join(dirname(named), 'gpgconf.exe') : join(run('git', ['--exec-path'], env), '../../../usr/bin/gpgconf.exe');
  if (!existsSync(gpgconf)) return null;
  const home = run(gpgconf, ['--list-dirs', 'homedir'], env);
  // Git's gpg names the folder as Git Bash does, with the drive letter as its first folder.
  let common = '';
  try { common = readFileSync(join(home.replace(/^\/([a-z])\//i, '$1:/'), 'common.conf'), 'utf8'); } catch { /* a home without one uses the plain keyring */ }
  return { gpgconf, home, programs: [.../^\s*use-keyboxd\b/m.test(common) ? ['keyboxd'] : [], 'gpg-agent'] };
}

// Every agent of this home. One that names no home serves the default one.
const agents = (home) => '@(Get-CimInstance Win32_Process -Filter "Name=\'gpg-agent.exe\'" | Where-Object { $_.CommandLine -notmatch "--homedir" -or $_.CommandLine -match ("--homedir\\s+" + [char]34 + "?" + [regex]::Escape(' + quote(home) + ') + "([\\s" + [char]34 + "]|$)") } | ForEach-Object { [int]$_.ProcessId })';

// The process id of the agent that serves this home, started outside every session when there is none. An agent that runs is never
// touched, wherever it runs, and none asks for a passphrase before something is signed.
export async function ensureAgent({ gpgconf, home, programs = ['gpg-agent'] }) {
  const lines = programs.map((name) => quote('"' + gpgconf + '" --homedir "' + home + '" --launch ' + name)).join(', ');
  const said = await ask('$find = { ' + agents(home) + ' }; $ids = @(& $find); $started = $false; if (-not $ids.Count) { $started = $true; $launched = @(); '
    + '$s = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }; '
    + 'foreach ($line in ' + lines + ') { $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $line; ProcessStartupInformation = $s }; if ($r.ReturnValue) { throw "code $($r.ReturnValue) for $line" }; $launched += $r.ProcessId }; '
    // An agent starts a copy of itself and ends, so it counts once the launchers ended and two looks find the same one alone.
    + '$last = 0; for ($i = 0; $i -lt 60 -and -not ($ids.Count -eq 1 -and $ids[0] -eq $last -and -not (Get-Process -Id $launched -ErrorAction SilentlyContinue)); $i++) { $last = $ids[0]; Start-Sleep -Milliseconds 400; $ids = @(& $find) } }; [pscustomobject]@{ pid = $ids[0]; started = $started } | ConvertTo-Json -Compress');
  const { pid, started } = JSON.parse(said);
  return { pid: pid ?? null, started };
}

// Which processes hold a job that ends this one when it closes. Windows tells nobody whose job a process is in, so the job handles of
// every process this person can open are asked. Reads only.
const HOLDERS = String.raw`
using System; using System.Collections.Generic; using System.Diagnostics; using System.Runtime.InteropServices;
public static class Jobs {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
  [DllImport("kernel32.dll")] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
  [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job, int kind, byte[] info, int length, IntPtr got);
  [DllImport("kernel32.dll")] static extern bool DuplicateHandle(IntPtr from, IntPtr handle, IntPtr to, out IntPtr copy, uint access, bool inherit, uint options);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind, IntPtr info, int length, out int got);
  // PROCESS_HANDLE_SNAPSHOT_INFORMATION (51): a count, then 40 bytes for each handle with its value first and its type at 28.
  static List<KeyValuePair<IntPtr, int>> Handles(IntPtr process) {
    var found = new List<KeyValuePair<IntPtr, int>>();
    for (int length = 1 << 16, got; ; ) {
      IntPtr info = Marshal.AllocHGlobal(length);
      try {
        int status = NtQueryInformationProcess(process, 51, info, length, out got);
        if (status == unchecked((int)0xC0000004)) { length = Math.Max(length * 2, got + 4096); continue; }
        if (status == 0) for (int i = 0, n = (int)Marshal.ReadInt64(info); i < n; i++) found.Add(new KeyValuePair<IntPtr, int>(Marshal.ReadIntPtr(info, 16 + 40 * i), Marshal.ReadInt32(info, 44 + 40 * i)));
        return found;
      } finally { Marshal.FreeHGlobal(info); }
    }
  }
  public static List<string> Of(int pid) {
    var holders = new List<string>();
    IntPtr target = OpenProcess(0x1000, false, pid), own = CreateJobObjectW(IntPtr.Zero, null);
    if (target == IntPtr.Zero) throw new Exception("process " + pid + " cannot be read");
    int type = Handles(GetCurrentProcess()).Find(h => h.Key == own).Value;
    foreach (var process in Process.GetProcesses()) {
      IntPtr from = OpenProcess(0x0440, false, process.Id);
      if (from == IntPtr.Zero) continue;
      foreach (var handle in Handles(from)) {
        IntPtr job; bool inside; var limits = new byte[144];
        if (handle.Value != type || !DuplicateHandle(from, handle.Key, GetCurrentProcess(), out job, 4, false, 0)) continue;
        // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE is 0x2000 in the flags at 16.
        if (IsProcessInJob(target, job, out inside) && inside && QueryInformationJobObject(job, 9, limits, 144, IntPtr.Zero) && (BitConverter.ToInt32(limits, 16) & 0x2000) != 0) holders.Add(process.ProcessName + " " + process.Id);
        CloseHandle(job);
      }
      CloseHandle(from);
    }
    return holders;
  }
}
`;

export async function holdersOf(pid) {
  const said = await ask('Add-Type -TypeDefinition ' + quote(HOLDERS) + '; [Jobs]::Of(' + Number(pid) + ') | Select-Object -Unique');
  return said ? said.split(/\r?\n/) : [];
}

// What the hook report says of the agent: { ok, line }.
export async function signingReport({ find = signingHome, list = async ({ home }) => JSON.parse(await ask('ConvertTo-Json -Compress -InputObject ' + agents(home))), holders = holdersOf } = {}) {
  const signing = find();
  if (!signing) return null;
  const [pid] = await list(signing);
  if (!pid) return { ok: false, line: 'signing: no gpg-agent runs, and the next commit starts one inside its own session; agenv hooks install-watch keeps one outside' };
  const inside = await holders(pid);
  if (!inside.length) return { ok: true, line: 'signing: gpg-agent ' + pid + ' runs outside every session' };
  return { ok: false, line: 'signing: gpg-agent ' + pid + ' runs INSIDE a session, held by ' + inside.join(', ') + ', and the passphrase goes when that ends' };
}

const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

// Looks whether the agent it knows still runs, which costs nothing, and asks Windows only when it knows none. A start that failed is
// tried again after a minute, since each try starts a PowerShell.
export function watchSigning({ find = signingHome, ensure = ensureAgent, every = 500, retry = 60_000, log = console.error } = {}) {
  let known;
  let busy = false;
  let wait = 0;
  async function check() {
    if (busy || (known && isRunning(known)) || Date.now() < wait) return;
    busy = true;
    const was = known;
    known = undefined;
    try {
      const signing = find();
      if (!signing) { wait = Date.now() + retry; return; }
      const { pid, started } = await ensure(signing);
      known = pid ?? undefined;
      if (!known) wait = Date.now() + retry;
      if (started) log('agenv hooks: ' + (was ? 'gpg-agent ' + was + ' ended' : 'no gpg-agent ran') + (known ? ', so ' + known + ' was started outside every session; the next signature asks for the passphrase' : ' and none could be started'));
    } catch (error) {
      wait = Date.now() + retry;
      log('agenv hooks: gpg-agent - ' + error.message);
    } finally {
      busy = false;
    }
  }
  void check();
  const timer = setInterval(check, every);
  return () => clearInterval(timer);
}
