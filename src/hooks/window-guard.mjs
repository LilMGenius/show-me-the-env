#!/usr/bin/env node
// PreToolUse guard: refuses a shell command an agent types when it would put a console window on a person's screen.
// WMI's Create method on Win32_Process starts its process in the caller's desktop session with a console shown unless a
// Win32_ProcessStartup carries ShowWindow 0, Start-Process shows one unless it passes -WindowStyle Hidden or -NoNewWindow,
// and a node one-liner that detaches a child without windowsHide gives that child a console of its own (measured
// 2026-12-10: an agent restarted two sheet servers with a hand-typed Invoke-CimMethod and two Windows Terminal windows
// stayed on the founder's screen). Scripts in a repository are checked by moatwheel repokit scripts/windowless.mjs and
// scheduled tasks by scripts/verify.ps1; a command typed by hand and a scratch script reach neither, so this hook reads them
// before they run.
// A line carrying "windowed: <reason>" is a window someone asked for and passes. When the hook cannot read its input or
// fails on it, it still refuses raw text that names a launch and lets everything else through: refusing every command
// on its own fault would stop the session, and allowing every one would reopen the window it exists to close.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WMI_CREATE = /Win32_Process\b[^\n]*\bCreate\b|\bMethodName\s+Create\b|\bwmic(?:\.exe)?\s+process\s+call\s+create/i;
const START_PROCESS = /\bStart-Process\s+(?:-FilePath\s+)?(?:['"$]|[\w.\\/:-]+\.exe\b|(?:pwsh|powershell|cmd|node|msiexec|wsl|bash|git|python|explorer)\b)/i;
const NODE_EVAL = /\bnode(?:\.exe)?["']?\s+(?:--\S+\s+)*(?:-e|--eval|-p|--print)\b/i;
const CHILD_CALL = /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\s*\(/;
const TASK_INTERACTIVE = /\bNew-ScheduledTaskPrincipal\b[^\r\n;]*\s-LogonType\s+['"]?Interactive\b/i;
const TASK_ACTION = /\bNew-ScheduledTaskAction\b[^\r\n;]*?\s-Execute\s+(?:"([^"]+)"|'([^']+)'|(\S+))/i;
const CONSOLE_EXECUTABLE = /(?:^|[\\/])(?:powershell|pwsh|cmd|node|python|bash)(?:\.exe)?$|\.(?:cmd|bat|ps1)$/i;
// A command that only searches, prints or records text names a launch without running one.
const READS_TEXT = /^\s*(?:&\s*)?['"]?(?:rg|grep|git|findstr|Select-String|sls|Get-Content|cat|type|echo|Write-Output|Write-Host)(?:\.exe)?['"]?(?:\s|$)/i;

const FIX = {
  wmi: 'pass a Win32_ProcessStartup with ShowWindow = [uint16]0 as ProcessStartupInformation',
  start: 'add -WindowStyle Hidden (or -NoNewWindow) to Start-Process',
  node: 'pass windowsHide: true to every child_process call that detaches',
  scratch: "start it with Start-Process -WindowStyle Hidden, or spawn 'conhost.exe --headless <program>', so what it starts inherits a hidden console",
};

// Text inside -EncodedCommand arguments, decoded, so a wrapped command is read like a plain one.
function decoded(command) {
  const out = [];
  for (const [, b64] of command.matchAll(/-(?:EncodedCommand|enc|e|ec)\s+([A-Za-z0-9+/=]{8,})/gi)) {
    try { out.push(Buffer.from(b64, 'base64').toString('utf16le')); } catch { /* not base64 */ }
  }
  return out;
}

// Text of a local .ps1 handed to pwsh/powershell -File, up to 1 MB.
function scripts(command) {
  const out = [];
  for (const [, quoted, bare] of command.matchAll(/-File\s+(?:"([^"]+\.ps1)"|'([^']+\.ps1)'|(\S+\.ps1))/gi).map((m) => [m[0], m[1] ?? m[2], m[3]])) {
    const file = quoted ?? bare;
    try { if (existsSync(file) && statSync(file).size < 1048576) out.push(readFileSync(file, 'utf8')); } catch { /* unreadable */ }
  }
  return out;
}

// A scratch script (*.local.*) reaches no repository check, so one that detaches a child is read here. windowsHide covers that
// child alone: it runs with no console, and each console program it starts opens a window of its own.
function detachedScratch(command, cwd) {
  if (/windowed:\s*\S/.test(command)) return false;
  for (const [, double, single, bare] of command.matchAll(/\bnode(?:\.exe)?["']?\s+(?:--\S+\s+)*(?:"([^"]+)"|'([^']+)'|([^\s"';&|]+))/gi)) {
    const name = double ?? single ?? bare;
    if (!/\.local\.[cm]?js$/i.test(name)) continue;
    const file = resolve(cwd ?? process.cwd(), name);
    try {
      if (!existsSync(file) || statSync(file).size >= 1048576) continue;
      const code = readFileSync(file, 'utf8');
      if (/detached:\s*true/.test(code) && !/conhost(?:\.exe)?['"][^\n]*--headless/i.test(code)) return true;
    } catch { /* unreadable */ }
  }
  return false;
}

// Task Scheduler allocates the terminal for the action, before the child's flags apply.
// Resolve only simple local assignments, never execute PowerShell to inspect a command.
function taskOpensConsole(token, bindings, line) {
  let exe = token;
  if (/^\$\w+$/.test(token)) {
    const value = bindings.get(token.toLowerCase());
    if (!value) return true;
    const names = [...value.matchAll(/(?:^|[\s"'(\\/])([\w.-]+\.(?:exe|cmd|bat|ps1))(?=$|[\s"')])/gi)];
    exe = names.at(-1)?.[1];
    if (!exe) return true;
  }
  if (/(?:^|[\\/])conhost(?:\.exe)?$/i.test(exe)) {
    const arg = /\s-Argument(?:s|List)?\s+(.+)/i.exec(line)?.[1] ?? '';
    const variable = /^\$\w+/.exec(arg)?.[0];
    const value = variable ? bindings.get(variable.toLowerCase()) : arg;
    return !/^[\s('"@]*--headless\b/i.test(value ?? '');
  }
  return CONSOLE_EXECUTABLE.test(exe);
}

function reasonIn(text) {
  const lines = text.split(/\r?\n|;\s*(?=\S)/);
  const interactiveTask = TASK_INTERACTIVE.test(text);
  const bindings = new Map();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/windowed:\s*\S/.test(line)) continue;
    if (interactiveTask) {
      const binding = /^\s*(\$\w+)\s*=\s*(.+)/.exec(line);
      if (binding) bindings.set(binding[1].toLowerCase(), binding[2]);
      const action = TASK_ACTION.exec(line);
      const executable = action && (action[1] ?? action[2] ?? action[3]);
      if (executable && taskOpensConsole(executable, bindings, line)) {
        return 'an interactive scheduled task opens its console before the child sees -WindowStyle Hidden: use wscript.exe or conhost.exe --headless as the task action';
      }
    }
    const before = lines.slice(Math.max(0, i - 5), i + 1).join('\n');
    if (WMI_CREATE.test(line) && !/ShowWindow/.test(before)) return 'WMI Create shows a console window: ' + FIX.wmi;
    if (START_PROCESS.test(line) && !/-WindowStyle\s+['"]?Hidden|-NoNewWindow/i.test(line)) return 'Start-Process shows a window: ' + FIX.start;
  }
  if (NODE_EVAL.test(text) && CHILD_CALL.test(text) && /detached|\.unref\(/.test(text) && !/windowsHide/.test(text) && !/windowed:\s*\S/.test(text)) {
    return 'a node one-liner detaches a child without windowsHide, which opens a console window: ' + FIX.node;
  }
  return null;
}

// The refusal reason for a shell command, or null when it shows no window.
export function windowedReason(command, cwd) {
  const text = Array.isArray(command) ? command.join(' ') : String(command ?? '');
  if (!text || (READS_TEXT.test(text) && !/[;&\n]|\|\s*(?:pwsh|powershell|cmd|node)\b/i.test(text))) return null;
  for (const part of [text, ...decoded(text), ...scripts(text)]) {
    const reason = reasonIn(part);
    if (reason) return reason;
  }
  if (detachedScratch(text, cwd)) return 'a scratch script starts a process with no console, and every program that process starts opens a window: ' + FIX.scratch;
  return null;
}

export function decide(payload) {
  const input = payload?.tool_input ?? {};
  const reason = windowedReason(input.command ?? input.cmd ?? input.script, input.workdir ?? payload?.cwd);
  if (!reason) return null;
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'agenv window guard: ' + reason + ". A window that is the point carries a 'windowed: <reason>' comment." } };
}

// The decision for raw stdin: the parsed payload's when it parses, otherwise one read straight from the raw text.
export function decideRaw(raw) {
  try { return decide(JSON.parse(raw.replace(/^\uFEFF/, ''))); } catch { /* unreadable: judge the raw text */ }
  try { return decide({ tool_input: { command: raw } }); } catch { return null; }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let raw = '';
  try { raw = readFileSync(0, 'utf8'); } catch { process.exit(0); }
  const out = decideRaw(raw);
  if (out) process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

