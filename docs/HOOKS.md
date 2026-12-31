# Hook repair

agenv repairs the plugin hooks that break on a Windows machine, at every session start and again for plugins added later. This page owns how that engine is built, run and tested; [docs/HOOK-CASES.md](./HOOK-CASES.md) maps each case to its runtime and test, and [docs/hook-cases](./hook-cases/) writes the cases.

## Use it

The agenv plugin carries the hooks. Install it into your host, then reload plugins or start a new session.

```bash
claude plugin marketplace add LilMGenius/show-me-the-env && claude plugin install agenv@show-me-the-env
codex plugin marketplace add LilMGenius/show-me-the-env && codex plugin add agenv@show-me-the-env
```

Without the plugin, `npx --yes --package show-me-the-env agenv hooks status` reports and `agenv hooks patch` repairs, immediately and without a digest. `agenv hooks` with no verb, `--help` or `-h` lists each verb and what it does and starts no repair ([`test/hooks-usage.test.mjs`](../test/hooks-usage.test.mjs)). `/agenv:patch` does the same inside a session. At the start of a session the plugin says so in one line, so a clean run can be told from a hook that never fired.

You need Windows 10 or 11 and Node.js, which Claude Code and Codex already bring. [Git for Windows](https://git-scm.com/download/win) matters only for plugins whose hooks are shell scripts.

| The error you see | What was wrong |
|---|---|
| `check.sh: No such file or directory` | Windows cannot run a `.sh` script directly |
| `semgrep: command not found` | The plugin expects a Unix tool you do not have |
| `'node' is not recognized` | Works in Git Bash, invisible to the process that launches hooks |
| `Python was not found; ... Microsoft Store` | Windows' placeholder `python3` shadows your real one |
| `JSON Parse error: Unrecognized token` | An invisible byte (BOM) at the top of a config file |
| `Cannot find module 'C:\Users...'` | Backslashes in a path eaten before the hook runs |
| `hook exited with code 1` on every hook of a Codex session that was fine an hour ago | Another Codex window updated the plugin and deleted the version this session was running |
| `hook exited with code -196608` on one plugin's hooks for a stretch right after it updated | The update emptied or removed the version this session runs from, and the hook starts a script there with `powershell -File`; `agenv hooks status` lists how long each root was gone |
| `SKILL.md: failed to read file (os error 2)` in a session opened before a skill install | The installer deleted the skill folder that session listed; the repair links it to the same skill installed elsewhere |
| `hook exited with code 1` on every prompt, from a hook in `~/.codex/hooks.json` that starts with a quoted path | Codex runs it through PowerShell, which cannot start a program from a quoted path; the repair rewrites its Windows command, and you trust the file again in `/hooks` |

It also repairs what no error message shows: CRLF line endings, a `hooks.json` no parser reads, and the patched entries themselves, whether one went missing, calls an interpreter on itself or aims at a target that is gone.

### Keep loaded plugin paths available across updates

Hook repair ships inside `agenv`, so a `hook-repair` version in a profile names the oldest `agenv` that will do. The running `agenv` meets it at that version or a newer one, and nothing is installed for it. A newer pin is blocked until `agenv` itself is updated. Its settings go through the commands of the hosts they name, so they wait for the hosts the same plan installs.

On Windows, a full `agenv load` checks the watcher for hosts that list `agenv@show-me-the-env` in `codexPlugins.enabled` or `claudePlugins.enabled`. An explicit `hook-repair` tool selection takes precedence and uses `settings.hook-repair.hosts`. In your own account, the plan checks the scheduled task, installed files, running process and first scan even when the plugin is already enabled. Applying the plan repairs the watcher without reinstalling enabled plugins. A temporary home or redirected host directory does not register a task. Use `agenv hooks status` to check whether an earlier watcher remains. If Windows denies removal, the replacement keeps running and `agenv hooks install-watch` reports the incomplete cleanup with exit code 3.

Run `agenv hooks install-watch` in the Windows account that runs the agents. The hidden `agenv-hook-watch` task starts at once and at sign-in, outside the plugin cache, keeps the hook server (CASE-54) and the gpg-agent commits are signed with (CASE-55) running outside every session, and checks for emptied or missing roots on cache changes, at least once a second while they keep coming, and every five seconds. It prefers the retained original bundle when that is safe and otherwise copies the newest installed sibling; an interrupted restore rolls back what it published, and a concurrent install is left alone. Between updates it stages a spare copy of each retained bundle, so a removed root goes back by one rename while its sessions wait, and an emptied one by one rename for each top-level folder, the version replaced last first (CASE-43, CASE-46); the roots with a spare that one scan finds vacant go back together on up to eight threads (CASE-47). Codex may ask for approval if the restored bytes differ. Each verified restore goes to `~/.codex/agenv-hooks/root-watch.log` as it lands, and one of a removed or emptied root says how long after the scan found it gone it came back, whether from its spare or by a copy, and when its restore started, ended its check before placing and was checked (CASE-48, CASE-49); `agenv hooks status` lists those of the last 24 hours, since the hooks that failed meanwhile leave no other trace (CASE-46). A spare carries its bundle's entry list, so the checks around placing read one tree, and install-watch waits for the new watcher's first scan while the watcher runs and writes `state=starting` lines, up to 150 s, rolling back one that exits or stops writing (CASE-49). The task follows agenv upgrades in the package directory that registered it and in global npm installs on its PATH, and keeps its registered copy as the fallback; it does not follow temporary npx downloads.

Everything runs on your machine and sends nothing anywhere. Outside the plugin cache it may back up and repair your hook settings and writes a short local run log.

### Coming from the earlier standalone plugin

The engine used to ship as a plugin and a scheduled task of its own. `agenv load` plans the removal of that plugin's cache on each host, through the host's own uninstall and marketplace-remove commands, and `agenv hooks install-watch` replaces the earlier watcher task. State, backups and restored copies carry over under their new names (CASE-42). Sessions opened before the move keep working: a root restored for one carries a dispatcher where its hook commands look, and a reopened session runs the new layout.

### Run Codex's hooks without a shell for each

On Windows, Codex 0.180.0 hashes a plugin's whole folder and starts a PowerShell before every plugin hook, inside that hook's own timeout, so on a busy machine most of them time out (CASE-53). `agenv hooks dispatch on` has one server run them instead, for every session. Approve the hooks named "agenv: running plugin hooks" once in `/hooks`, then start a new session; until then Codex keeps running every hook itself. `agenv hooks dispatch off` gives them all back, and `agenv hooks dispatch status` says which it is.

## Work principles

**Automated self-healing, not one-off fixes.** When a Windows bug is reported, never fix it on the machine: match the error, encode the detection in `src/hooks/rules.mjs` or `src/hooks/verify.mjs`, and make the repair automatic, so it reaches every user's next session unattended.

**Codex and Claude hook surfaces differ.** Claude repair rewrites the hook `command` in place; Codex repair keeps `command` and adds `commandWindows`, because Codex has a Windows hook field and the portable command must keep running on macOS and Linux. That difference lives in `src/hooks/hosts.mjs` and nowhere else.

**One root cause is one issue type.** Extend an existing check for a variant, fold an overlapping case into the existing one. **CASE-NN are stable discovery-order IDs**: append at the next free number and never renumber, because the patch skill and git reference them.

Before committing: add the CASE to docs/hook-cases, update `skills/patch/SKILL.md` for a new symptom, issue type or command, keep the issue-type vocabulary of `src/hooks/verify.mjs` and the skill equal, and add the fixture and test to `test/hooks` in the same commit.

## Architecture

One engine and one entry point: the plugin's own hooks, `agenv hooks` and the skill reach the same code.

```
src/hooks/cli.mjs      entry: [patch|heal|status|watch] [claude|codex] [--changed-only] [--announce]
src/hooks/heal.mjs     orchestration, state folder, heartbeat, changed-only guard
src/hooks/background-heal.mjs   the one background heal a prompt starts, its lock and its report (CASE-44)
src/hooks/patch.mjs    scan installed plugins, write hook descriptors, rewrite hooks.json
src/hooks/verify.mjs   post-patch health checks and auto-repair (the issue-type vocabulary)
src/hooks/settings.mjs user-level hook-command rewrites: ~/.claude/settings.json, ~/.codex/hooks.json
src/hooks/rules.mjs    what is incompatible, hook names, descriptor shapes
src/hooks/hosts.mjs    Claude and Codex descriptors and plugin enumeration
src/hooks/stale.mjs    puts back or takes away the plugin versions the plan names, for the sessions still running from them (CASE-35, 36, 39)
src/hooks/root-plan.mjs       decides which versions those are (CASE-36, 45, 51)
src/hooks/plugin-cache.mjs    reads what a host's plugin cache holds: installs, copies, leftovers (CASE-38, 45)
src/hooks/root-records.mjs    remembers the versions seen, replaced and gone
src/hooks/root-log.mjs        writes and reads the restore lines of root-watch.log (CASE-46, 48, 49)
src/hooks/versions.mjs        orders versions as a host does
src/hooks/retention.mjs       keeps each version's original bundle and its spare outside the plugin cache (CASE-40, 43)
src/hooks/restore-bundles.mjs puts removed versions back from those, many at once (CASE-47, 48, 49)
src/hooks/root-placement.mjs  puts a staged tree into a vacant root and takes it back out (CASE-46)
src/hooks/bundle-tree.mjs     compares and copies plugin trees
src/hooks/watch.mjs, watch-install.mjs   the resident watcher (CASE-41, 43)
src/hooks/processes.mjs which processes can still run from a retired version (CASE-51)
src/hooks/skills.mjs   links a skill folder an open session listed and lost (CASE-37), unless a plugin ships it (CASE-52)
src/hooks/env.mjs      functional interpreter probes, encoding-safe file IO
src/hooks/dispatch-*.mjs   the hook dispatcher: which hooks run, their approval, their start, their joined answer, the switch (CASE-53)
src/hooks/codex-upkeep.mjs, outcomes.mjs, notify.mjs   what the background repair does for Codex: the switch, failed runs, notify
src/hooks/retired.mjs  the one module that names what earlier releases called things (CASE-42)
src/commands/hook-watch.mjs   registers, replaces and retires the scheduled watcher task
src/commands/hook-watch-state.mjs   reads that task, its processes and its log (CASE-56)
hook-dispatch/         run-hook.cmd (cmd and bash polyglot, BOM-free, CASE-01), run.mjs (CASE-29), hooks.map.json, the two hook manifests, server.mjs (built by tools/release/hook-server.mjs)
```

`heal` is the silent hook-driven repair, `status` the read-only report, and `patch` the one a person runs: report, then repair only if unhealthy (CASE-30). `src/hooks/rules.mjs` is the one module worth reading to understand what the repair does; the rest is plumbing.

**Why Node, not bash.** The first version was a JSON transformation program written in a language that cannot parse JSON: text-matching hook commands with awk and sed caused CASE-05, 16, 19 and 24, and a 17 s profile was about 300 coreutils forks. Node is already a hard dependency of Claude Code, so it costs nothing, and a full repair run went from 21 s to 0.35 s.

**Language boundary.** Everything is Node except `hook-dispatch/run-hook.cmd`, a cmd and bash polyglot, because cmd.exe dispatches a hook on Windows and cannot be handed a `.mjs`. Both halves start node on `hook-dispatch/run.mjs`, so no decision lives in either. Do not add a third language or widen this boundary.

### State folder

`~/.claude/agenv-hooks/` (`~/.codex/agenv-hooks/` for Codex) holds `root` (the newest real agenv install, or the engine that ran the heal: CASE-11), `stamp` and `seen.json` (the `--changed-only` baseline: CASE-26), `heal.lock` and `last-heal.txt` (the one background heal a prompt starts: CASE-44; and what the last heal, watcher repair or `dispatch on|off` said, under its time and empty when it had nothing to say: CASE-53), `last-run.log` (the heartbeat), `roots.json` and `retired-roots.json` (version roots seen and first observed removals, forgotten once no process could still load them: CASE-36, CASE-51), `gone-roots.json` (version roots retired for good, so a repair already running cannot bring one back: CASE-51), `skills.json` (skill folders the host listed, kept 7 days: CASE-37) and `retained/` (original bundles: CASE-40, each with a spare copy: CASE-43).

### Conventions

1. **Fail-safe to no-op.** `run-hook.cmd` exits 0 when `node` is absent, `run.mjs` exits 0 when the hook name, its target or a usable bash is missing, each after one stderr line, `cli.mjs` exits 0 off Windows, every per-plugin repair is wrapped so one unreadable plugin never aborts the run, and interpreter probes return `null` instead of throwing. A missing shipped file is an installation defect and fails loud.
2. **Do work once, boundedly.** Probes are memoized per process, directory checks run once per install tree, the `UserPromptSubmit` path stats a cached watch list and enumerates nothing (CASE-26), and every subprocess has a timeout. A hook on every prompt never waits on a host CLI or a bulk copy: the guard hands its heal to one background worker and returns, since a subprocess timeout longer than the hook's own bounds nothing (CASE-44).
3. **Stay quiet, except where silence is the bug.** A `UserPromptSubmit` hook's stdout enters the model's context, so progress goes to stderr and proof of run to disk (CASE-25). `status`, `patch` and `heal --announce` at SessionStart speak on purpose (CASE-32).
4. **Single sources of truth.** `rules.mjs` for decisions, `env.mjs` for probes and file IO (an interpreter counts only if it runs: CASE-09), `hosts.mjs` for host differences. `hook-dispatch/run.mjs` is the one file allowed a second copy, because it ships alone into foreign plugins; a test asserts it reads the descriptor file name `rules.mjs` exports.

## Tests

`node test/hooks/run.mjs` runs the CASE suite, and `test/hooks.test.mjs` runs it inside the repository's own test run on Windows. Coverage is derived from the catalogue: the runner reads every `CASE-NN` heading in docs/hook-cases and matches it with the CASE-NNs named in passing tests, so an uncovered CASE fails the run, and a CASE no test can exercise (CASE-14 is a work principle) needs a written waiver that goes stale when it stops being needed.

`test/hooks/fixtures.mjs` holds the synthetic broken plugins as data, `test/hooks/harness.mjs` the sandbox with a private `$HOME`, and `test/hooks/cases/` the tests, one file per subject with what several of them stage in `test/hooks/staging.mjs`, so a run never touches a real machine's plugins. One fixture is executed, by the CASE-07 end-to-end gate; every other test reads the descriptor the repair wrote. The fake `codex` on `PATH` is the one unavoidable shim, since enumeration runs `codex plugin list --json`. The suite also keeps a stand-in session of each host running (`openSessions`), since a replaced version comes back only for a session that was open before (CASE-51). There is no lane that clones real plugins: it would buy a network dependency to re-prove what a synthetic fixture proves.
