---
name: patch
description: |
  Diagnoses and fixes Claude Code / Codex plugin hook failures on Windows.
  Use this skill when:
  - a hook fails at SessionStart, UserPromptSubmit, PostToolUse, Stop, or any other event ("hook error", "훅 에러")
  - "Hook load failed", "JSON Parse error", or "Unrecognized token" appears while hooks load
  - the user asks to fix or patch hooks ("fix hooks", "훅 수정", "플러그인 호환성")
  - plugins were just installed or updated on Windows
  Do NOT use on macOS or Linux, where hooks work natively.
argument-hint: Optional host to check (claude or codex; omit for both)
allowed-tools: ["Bash", "Read"]
---

# Patch Windows Plugin Hooks

Match the message the person saw to a row of the symptom table and run that row's command. Each CASE is written up in the [case catalogue](https://github.com/LilMGenius/show-me-the-env/blob/main/docs/HOOK-CASES.md); read one only when a row's command did not settle the symptom.

## Run agenv

Confirm the platform is `win32`; on macOS and Linux there is nothing to repair. `agenv hooks <verb>` below is the CLI of the plugin that supplied this skill: set `skill_file` to the absolute path of this `SKILL.md` and run

```bash
node "$(dirname -- "$skill_file")/../../bin/agenv.mjs" hooks <verb> $ARGUMENTS
```

which works in a marketplace cache with no `node_modules`. When that version directory is gone or this skill was linked by itself, run `npx show-me-the-env hooks <verb>` from [the install reference](https://github.com/LilMGenius/show-me-the-env/blob/main/references/install.md). `$ARGUMENTS` is `claude`, `codex` or empty for both. `patch` reports, repairs what is not healthy and reports again, and on a healthy host changes nothing; `status` reports and changes nothing.

## Symptoms

The first row that matches wins; the rows run from load errors through runtime failures to a message that is not a hook's.

| What the person saw | Cause | Run | CASE |
|---|---|---|---|
| `JSON Parse error: Unrecognized token ''` · `Hook load failed: JSON Parse error` · `﻿:: command not found` · `﻿#!/bin/bash: No such file or directory` · `<<(을)를 지정된 경로를 찾지 못했습니다` (mojibake `<<��(��) ...`) | a UTF-8 BOM, CRLF line endings or invalid JSON in a hooks.json, a hook script or the polyglot `.cmd` | `agenv hooks patch` | CASE-01, 02, 05 |
| `No such file or directory` for a hook command · `bash: .../<interpreter>: No such file or directory` · `SyntaxError` from python3 or node on a `.py`/`.js` hook file | a `.sh` script or bare Unix command cmd.exe cannot run, an entry naming the interpreter as its script, or a bash script under a `.py`/`.js` name calling the interpreter on itself | `agenv hooks patch` | CASE-07, 08, 22, 24 |
| `Python was not found; run without arguments to install from the Microsoft Store` | bare `python3` reaches the Store alias stub | `agenv hooks patch`; when `python3_stub` stays after it, no real Python exists: install one from [python.org](https://www.python.org/), restart and patch again | CASE-09, 21 |
| `MODULE_NOT_FOUND` in a Node hook · `'node' is not recognized...` / `'node'은(는) 내부 또는 외부 명령...` (mojibake `'node'��...`) | a backslash `C:\...` path, or a bare interpreter cmd.exe cannot find, in a `settings.json` hook | `agenv hooks patch claude` | CASE-20, 23 |
| `hook exited with code 1` on every prompt from a hook in `~/.codex/hooks.json` or a `[[hooks.*.hooks]]` table in `config.toml` whose command starts with a quoted path such as `"C:/Program Files/nodejs/node.exe" "...mjs"` | the PowerShell session shell cannot start a program from a quoted path (`ParserError`) | `agenv hooks patch codex`, then the person trusts hooks.json again in `/hooks`; a `config.toml` hook is edited by hand to the line the report prints | CASE-31 |
| `hook exited with code 1` or `Hook failed └ hook exited with code -196608` on one plugin's hooks in open Codex sessions after that plugin updated · `plugin root is not a directory` · `unsupported plugin entry type: ...\<version>\bin` · agenv's own hooks failing in sessions opened before an upgrade, a version going down or the plugin's rename | the update emptied or removed the version directory those sessions run from, or left a junction there that Codex refuses (-196608 is Windows PowerShell's `-File` naming a script that is gone) | `agenv hooks patch codex`. When it already prints `healthy`, nothing is left to repair: the watcher put the root back and the next hook runs, and its `vacant roots` lines say how long the root was gone. When it recurs after every update, `agenv hooks install-watch` | CASE-35, 36, 38, 39, 40, 43, 46 |
| `patch` restores the same newer version of another plugin (`missing root <plugin>/<version>`) on every run, and Codex logs `failed to load plugin: missing or invalid plugin.json` | the plugin's catalogue moved it back to an older version, and Codex loads the highest version directory | `agenv hooks patch codex` | CASE-36 |
| old version folders named `<version>.backup-<digits>` come back minutes after they are deleted, and Codex lists a plugin's skills from one | a host's temporary swap backup was recorded and restored as a removed root | `agenv hooks patch codex` | CASE-45 |
| `SKILL.md: failed to read file (os error 2)` for a skill under `~/.agents/skills` or `~/.claude/skills` after a skill install | the installer deleted and rewrote the folder, or removed it from one skills root while another still holds it | `agenv hooks patch`; a skill no root holds any more was removed on purpose, and nothing is left to repair | CASE-37 |
| `plugin contents changed; hook approval required` on a plugin's hook after that plugin updated | the Codex process was started without `--dangerously-bypass-hook-trust` (a bare `codex`, the desktop app's app-server, a `codex exec`), and it checks every plugin hook's approval against the whole bundle | `agenv hooks patch codex`: it carries the approval the person gave in `/hooks` to the new bundle for each hook whose declaration did not change. A hook it leaves out is new or changed, and approving it in `/hooks` is the person's act | CASE-51 |
| `Hook failed └ hook timed out after 20s` on agenv's own `UserPromptSubmit` hook (`heal codex --changed-only`) | an agenv older than this skill ran the whole heal inside the hook | `agenv hooks status codex`: this version's guard returns at once and heals in the background, reporting to `~/.codex/agenv-hooks/last-heal.txt`, so a machine still running an older agenv updates it by [the install reference](https://github.com/LilMGenius/show-me-the-env/blob/main/references/install.md) | CASE-44 |
| `Hook failed └ hook timed out after Ns` on any other hook, often several at once on a busy machine | starting the session shell and the hook's interpreter spends the timeout before the hook's own work begins | `agenv hooks status codex --slow`: each `slow hook` line names a hook whose launcher start spends half its timeout here. Then read the machine's load (machinekit load); a hook missing from those lines is slow in its own work, which its owner fixes. A user hook's timeout is raised in the file its installer writes hooks.json from, never in the live hooks.json, and trusted again in `/hooks`. A plugin hook's timeout is its owner's: an edit in the plugin cache changes its bundle hash and stops the hook in every session without `--dangerously-bypass-hook-trust` | CASE-50 |
| no agenv line at session start and no new `last runs` entry, on Codex only | an upgrade changed the hook manifest and Codex skips an untrusted hook without a word; or the plugin is disabled, or Node is not on PATH | `agenv hooks patch` repairs by hand; trusting the hook again in `/hooks` is the person's act | CASE-33 |
| `Failed <server>.<tool>` then `Mcp error: -32001: Unknown tool({"name":"<tool>"})`, no hook named, usually in a session open for days | not a hook: the session read the server's tool list when it opened, and the server has since removed or renamed that tool | nothing to repair: a new session reads the current list, and restarting the computer changes nothing | not a hook |

The two CP949-garbled errors differ: `<<(을)를 지정된 경로...` is a BOM in the polyglot `.cmd` (CASE-01), `'node'...내부 또는 외부 명령` a bare interpreter in settings.json (CASE-23). A message no row matches: run `agenv hooks patch`, then read Troubleshooting.

## Read the output

Each host section says how many hook files it scanned, then one line per problem; `after repair` heads the proof pass, and `healthy` means nothing is left. The prefixes are closed: the issue types are those of `src/hooks/verify.mjs`, and every root and skill line but `restored root` blocks `healthy` until the repair settles it.

| Line prefix | Meaning |
|---|---|
| `incompatible` | a hook that needs patching and has not been patched |
| `bom` | a UTF-8 BOM in a hook file |
| `json_crlf` | CRLF line endings in hooks.json |
| `json_invalid` | hooks.json does not parse |
| `wrapper_missing` | a patched hook has no entry in the hook map |
| `wrapper_broken` | a hook entry names a target that cannot run |
| `wrapper_orphan` | a file in the hook directory that nothing dispatches |
| `cmd_missing` | the dispatcher is missing from the hook directory, or older than the shipped one |
| `recursive_wrapper` | a hook script calls an interpreter on itself and loops |
| `python3_stub` | a python hook with no working interpreter installed |
| `backslash_path` | a settings.json hook command with Windows backslash paths |
| `bare_command` | a settings.json hook command cmd.exe cannot resolve |
| `quoted_command` | a Codex user hook (`~/.codex/hooks.json`, or inline in `config.toml`, reported for a hand edit) that opens with a quoted path PowerShell cannot run |
| `unread list` | the host CLI gave no plugin list, so no hook file was checked; the next prompt tries again |
| `missing root`, `emptied root` | a version directory a recorded session may run from was removed, left empty or made a junction; the repair restores a real copy |
| `outdated root` | a restored copy of a version no longer installed; the repair copies the installed one again |
| `shadowing root`, `lapsed root`, `backup root` | links only, above the installed version and named by no record; past its grace period with no session holding it; or a copy at a host's backup name. The repair removes it |
| `restored root` | already a real copy, listed beside `healthy` for the sessions still running from it |
| `missing skill`, `emptied skill`, `dangling skill` | a skill folder open sessions listed and cannot read while another skills root holds it; the repair links it there |

Three blocks follow the lines. `vacant roots in the last 24 hours` lists each root the watcher found gone and put back, when, after how many seconds and from what; every hook run from it meanwhile failed, and Codex keeps no other record of those runs. `slow hooks` appears with `--slow` only, one line per slow hook: `slow hook  <hook> [<Event>]  timeout <s> s, launcher start <ms> ms (<shell> -Command <no-op>)  <what to do>`. `last runs` is the heartbeat, one line per heal with its duration and counts; a hand-run repair writes the same line, so it proves a heal ran and never that the hook fired, and `(never run)` means the hook never dispatched.

## Report back

Summarize as a table: `Plugin | Issue | Detail`. A repair lands on disk while the running session keeps the hook config it loaded: tell the person to run `/reload-plugins`, or it applies in the next session (CASE-13). When the report names a Codex user hooks file to trust again, tell the person to trust it in `/hooks`; until then Codex skips its hooks silently, and granting trust is the person's call (CASE-33). A plugin update that reverts a repair is expected: the next prompt patches again (CASE-13, 26).

## Troubleshooting

- **Codex shows only `hook exited with code N`:** Codex hides the hook's stderr, and the code is the launcher's: a script that does not exist exits -196608 under `powershell -File`, 64 under `pwsh -File` and 1 under `node`, `cmd /C` or `pwsh -Command`. Replay the hook's `commandWindows` from its `hooks/*.json` under `pwsh -Command`, with `${PLUGIN_ROOT}` replaced by the version directory the session loaded, and read its stderr.
- **Still failing after a repair:** read the plugin's `_hooks/hooks.map.json` and run `claude --debug hooks`. An entry that runs a shell script needs Git Bash at `C:\Program Files\Git\bin\bash.exe`, or `WH_BASH_EXE` set to a non-standard install.
