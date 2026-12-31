# Codex hook runs

How long Codex gives a hook before the hook starts: the timeout a loaded machine spends on starting the session shell and the launcher. See also [Engine internals](./engine-internals.md) for agenv's own 20-second guard (CASE-44).

## CASE-50: hooks timed out after 5 s on a loaded machine while their own work took milliseconds
- **Symptom**: Codex prints `Hook failed └ hook timed out after 5s` on a machine under load, for hooks declared with `"timeout": 5`: four user hooks in `~/.codex/hooks.json` (a PreToolUse gate, UserPromptSubmit, Stop, SessionStart), six omo 5.1.111 plugin hooks and one codexclaw plugin hook. Codex keeps no record of a hook run (the rollout holds only the hook's prompt items, and `logs_2.sqlite` an app-server `hook/completed` event with no hook, duration or outcome), so the message is the only trace.
- **Measured** 2026-12-14 16:51-16:53 KST on the leader (96 processes against a limit of 72, CPU 72 % for 298 s): each command started the way Codex 0.177.4 starts it there, the session shell `pwsh -NoProfile -Command` with Codex's exit-code tail, the hook input on stdin and no window, three runs each, wall time from spawn to exit:

  | hook | timeout | wall ms (3 runs, sorted) |
  | --- | --- | --- |
  | `pwsh -NoProfile -Command exit 0` (baseline) | | 665 |
  | `pwsh -NoProfile -Command node -e 0` (baseline) | | 1,699 |
  | user PreToolUse gate (node) | 5 s | 1,504 / 2,465 / 3,516 |
  | user UserPromptSubmit (node) | 5 s | 1,547 / 1,568 / 1,655 |
  | user Stop (node) | 5 s | 1,774 / 3,187 / 5,309 |
  | user SessionStart on resume (node) | 5 s | 2,845 / 3,410 / 4,475 |
  | omo 5.1.111 ultrawork trigger, UserPromptSubmit (its `commandWindows`) | 5 s | 2,494 / 3,775 / 6,572 |
  | omo 5.1.111 git-bash advice, PreToolUse (its `commandWindows`) | 5 s | 2,819 / 2,956 / 6,350 |
  | codexclaw recall, UserPromptSubmit (node) | 5 s | 1,928 / 2,540 / 4,138 |

- **Root cause**: the hooks' own work is small: the PreToolUse gate's own log holds 2,291 runs from 2026-12-13 15:00Z to 2026-12-14 07:20Z with p50 50 ms, p99 140 ms and max 629 ms. The time goes to starting the session shell and node, which the load stretches, and Codex counts it against the timeout. omo's Windows command starts a second shell inside the first: `powershell -NoProfile -ExecutionPolicy Bypass -File <root>/components/bootstrap/scripts/node-dispatch.ps1`, Windows PowerShell 5.1 looking up node before node starts. In a session started without `--dangerously-bypass-hook-trust` Codex also hashes the whole plugin bundle inside the same timeout before it starts a plugin hook (CASE-51).
- **What fixes each part**: the user hooks are moatwheel's, and moatwheel's installer, which writes `hooks.json`, raises them to 10 s (moatwheel `hook-timeout-mw-1214`); the live `hooks.json` is not edited by hand, since the installer writes it again, and a timeout change is a new declaration that is trusted again in `/hooks`. omo's second shell is fixed upstream in code-yeongyu/oh-my-openagent#13526, merged 2026-12-14 02:10Z as 98dbde6, which v5.1.111 (03:17Z) does not carry (it was cut from a base 131 commits behind the merge), so the fix arrives with the next omo release and no second pull request is filed. A plugin hook's timeout is never edited in the plugin cache: that changes the bundle hash, and every session without the bypass flag then refuses the hook (CASE-51).
- **Detection**: `agenv hooks status codex --slow` lists every Codex hook a session runs (`~/.codex/hooks.json`, `[[hooks.<Event>.hooks]]` tables in `config.toml` and each installed plugin's hooks files, agenv's own excepted), starts each distinct launcher three times with a no-op (the session shell, PowerShell 7 when it is on PATH, running the hook's own interpreter with `-e 0`, `-c 0`, `exit 0` or the like, never the hook itself) and prints one `slow hook` line for each hook whose slowest start spends at least half its timeout, with the hook, its timeout, the measured milliseconds and what to do. A hook with no timeout has Codex's default: 600 s, or 1 s capped at 3 s for SessionEnd and Interrupt. `src/hooks/status.mjs` owns it, and only `--slow` asks for it, since it starts processes.
- **Regression gate**: `test/hooks/slow-hooks.test.mjs`, run by one test in `test/hooks/cases/other-suites.mjs`. A planted home holds a user hook with a 1-second timeout and one with the default, and a `node.cmd` ahead of the real node on PATH waits about two seconds before it starts node. `status codex --slow` must name the 1-second hook with its measured start and not the other, the hook script must not have run, and `status` without the flag must start no launcher. On the code before this case it fails: no slow line.
- **Not covered**: the second program a launcher starts (omo's node behind its Windows PowerShell), since starting it with a no-op means knowing the script's own lookup, and the bundle hash a session without the bypass flag adds.
- **Note**: no issue type. A slow launcher is the machine's load or a hook owner's choice, and nothing on disk is wrong.
