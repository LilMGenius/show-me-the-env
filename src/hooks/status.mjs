// Slow hooks: which Codex hook's launcher takes so long to start on this machine that its
// timeout is half spent before its own work begins (CASE-50).
//
// A hook's own work is small (moatwheel's gate: p99 140 ms over 2,291 runs); under load the time
// goes to starting the session shell and the hook's interpreter, which Codex counts against the
// timeout. So each hook's launcher is started here with a no-op, the session shell running the
// hook's interpreter with nothing to do, never the hook itself, so nothing a hook does runs. It
// starts processes, which is why only an explicit --slow on status or patch asks for it.

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { readJson } from './env.mjs';
import { eachHook } from './hosts.mjs';

// What starts each interpreter and returns at once.
const NO_OP = {
  node: '-e 0', bun: '-e 0', deno: 'eval 0',
  powershell: '-NoProfile -Command exit 0', pwsh: '-NoProfile -Command exit 0',
  cmd: '/d /c exit 0', python: '-c 0', python3: '-c 0', py: '-c 0', bash: '-c :', sh: '-c :',
};
const RUNS = 3;
// What Codex appends to a PowerShell -Command hook (build_command in codex-rs/hooks/src/engine/command_runner.rs).
const EXIT_TAIL = '\nif ($?) { exit 0 }\nif ($LASTEXITCODE) { exit $LASTEXITCODE }\nexit 1';

// Codex's timeouts (normalize_command_hook in codex-rs/hooks/src/engine/discovery.rs): SessionEnd and
// Interrupt default to 1 s and stop at 3 s, every other event defaults to 600 s.
export function timeoutOf(event, timeout) {
  const set = Number.isInteger(timeout) ? timeout : undefined;
  return ['SessionEnd', 'Interrupt'].includes(event) ? Math.min(Math.max(set ?? 1, 1), 3) : Math.max(set ?? 600, 1);
}

// Every Codex hook a session runs: the user's hooks.json, the hooks the host descriptor reads inline
// from Codex's own settings, and each installed plugin's hooks files, each with the Windows command Codex picks.
export function listCodexHooks(host, plugins) {
  const windows = (hook) => [hook.commandWindows, hook.command_windows, hook.command].find((c) => typeof c === 'string');
  const fromFile = (file, source, advice) => {
    const { ok, data } = readJson(file);
    return ok ? [...eachHook(data)].map(({ event, hook }) => ({ source, event, command: windows(hook), timeout: timeoutOf(event, hook.timeout), advice })) : [];
  };
  return [
    ...fromFile(host.userHooksFile, 'hooks.json', 'user'),
    ...host.userTomlHooks().map((t) => ({ source: t.where, event: t.event, command: t.command, timeout: timeoutOf(t.event, t.timeout), advice: 'toml' })),
    ...plugins.flatMap((p) => fromFile(p.hooksFile, p.id, 'plugin')),
  ].filter((h) => typeof h.command === 'string' && h.command.trim());
}

// The no-op line that starts only the program a hook command starts.
export function launcherOf(command) {
  const line = command.trim().replace(/^&\s*/, '');
  const m = line.match(/^"([^"]+)"|^'([^']+)'|^(\S+)/);
  const program = m[1] ?? m[2] ?? m[3];
  const name = program.replace(/\\/g, '/').split('/').pop().toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  if (!NO_OP[name]) return 'exit 0';
  return (m[3] ? program : "& '" + program.replace(/'/g, "''") + "'") + ' ' + NO_OP[name];
}

// The shell Codex starts a hook in here: PowerShell 7 when it is on PATH, Windows PowerShell otherwise.
function sessionShell() {
  const found = spawnSync('where.exe', ['pwsh'], { encoding: 'utf8', windowsHide: true });
  const pwsh = found.status === 0 && found.stdout.split(/\r?\n/).find(Boolean);
  if (pwsh) return { exe: pwsh.trim(), name: 'pwsh' };
  return { exe: join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), name: 'powershell' };
}

function startMs(shell, noOp) {
  let slowest = 0;
  for (let i = 0; i < RUNS; i++) {
    const started = process.hrtime.bigint();
    spawnSync(shell.exe, ['-NoProfile', '-Command', noOp + EXIT_TAIL], { stdio: 'ignore', windowsHide: true, timeout: 60000 });
    slowest = Math.max(slowest, Number((process.hrtime.bigint() - started) / 1000000n));
  }
  return slowest;
}

const ADVICE = {
  user: () => 'a user hook: raise its timeout in the file its installer writes hooks.json from, then trust it again in /hooks',
  toml: (h) => 'a user hook: raise its timeout at ' + h.source + ', then trust it again in /hooks',
  plugin: () => 'a plugin hook: ask its owner to raise the timeout or start it faster. Editing the cache changes the bundle hash. Review the update in the Codex CLI /hooks before trusting it',
};

// Each hook whose launcher, started here, spends at least half its timeout. Each launcher is timed once.
export function slowHooks(host, plugins) {
  const shell = sessionShell();
  const measured = new Map();
  const hooks = listCodexHooks(host, plugins);
  const slow = hooks.flatMap((h) => {
    const noOp = launcherOf(h.command);
    if (!measured.has(noOp)) measured.set(noOp, startMs(shell, noOp));
    const ms = measured.get(noOp);
    return ms * 2 >= h.timeout * 1000 ? [{ ...h, ms, launcher: shell.name + ' -Command ' + noOp }] : [];
  });
  return { shell, hooks: hooks.length, launchers: measured.size, slow };
}

export function slowReport({ shell, hooks, launchers, slow }) {
  const head = '\n\n  slow hooks: ' + hooks + ' Codex hook(s), ' + launchers + ' launcher(s) started here with a no-op under '
    + shell.name + ', slowest of ' + RUNS + ' runs each';
  if (!slow.length) return head + '\n    none spends half its timeout starting';
  const ms = (n) => n.toLocaleString('en-US');
  return head + '\n' + slow.map((h) => '    slow hook  ' + h.source + ' [' + h.event + ']  timeout ' + h.timeout + ' s, launcher start '
    + ms(h.ms) + ' ms (' + h.launcher + ')  ' + ADVICE[h.advice](h)).join('\n')
    + '\n  a launcher this slow is the machine first: read its load (machinekit load) before changing a hook';
}
