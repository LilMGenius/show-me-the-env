// Installs the window guard (window-guard.mjs) as a Codex user hook instead of a plugin hook.
// Codex pins a plugin hook's approval to the bytes of the whole plugin bundle (plugin_content_hash, checked in
// codex-rs/hooks/src/engine/plugin_trust.rs), so every agenv release left the guard approved by nobody, and a session
// without --dangerously-bypass-hook-trust skipped it before it ran (measured 2026-12-11: "PreToolUse Failed" and the
// launch ran). A hook in ~/.codex/hooks.json is approved by its declaration alone (hook_trust_status in
// codex-rs/hooks/src/engine/discovery.rs), so the hook names a copy at a path no release changes and only the copy is
// rewritten when the guard changes: the command, its matcher and its position stay what the person approved once.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Named by what a tool does, since a host update can hand shell commands to a new tool: on 2026-12-29 they went to
// mcp__git_bash__run, and a matcher that listed the older tools by name never saw them.
export const MATCHER = '([Bb]ash|[Ss]hell|[Tt]erminal|exec_command)';
// Any earlier copy's hook, wherever it pointed, is the one this replaces.
const MARK = '/show-me-the-env/window-guard/window-guard.mjs';

const slashes = (p) => p.replace(/\\/g, '/');
export const isGuardHook = (hook) => slashes(String(hook.command ?? '')).includes(MARK);
export const guardPath = (home) => join(home, '.local', 'share', 'show-me-the-env', 'window-guard', 'window-guard.mjs');
// Bare node and a forward-slash path: a command that opens with a quoted path fails under a PowerShell session shell
// (CASE-31), and backslashes are lost to shell unescaping (CASE-20).
export const guardCommand = (home) => 'node "' + slashes(guardPath(home)) + '"';

// The changes made, each { type, path }; an empty list when everything already matched.
export function ensureWindowGuard({ home, source }) {
  const changes = [];
  const target = guardPath(home);
  const wanted = readFileSync(source);
  if (!existsSync(target) || !readFileSync(target).equals(wanted)) {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    changes.push({ type: 'guard_script', path: target });
  }

  const file = join(home, '.codex', 'hooks.json');
  let data = { hooks: {} };
  if (existsSync(file)) {
    try { data = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return changes; }
  }
  data.hooks ??= {};
  const groups = (data.hooks.PreToolUse ??= []);
  const group = { matcher: MATCHER, hooks: [{ type: 'command', command: guardCommand(home), timeout: 10, statusMessage: 'agenv: checking the command opens no window' }] };
  const at = groups.findIndex((g) => (g.hooks ?? []).some(isGuardHook));
  if (at >= 0 && JSON.stringify(groups[at]) === JSON.stringify(group)) return changes;
  if (at >= 0) groups[at] = group; else groups.push(group);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  changes.push({ type: 'guard_hook', path: file, retrust: file });
  return changes;
}

