# Plugin Discovery & Hosts

See [Plugin cache recovery](./plugin-cache-recovery.md) for CASE-35, CASE-36 and CASE-38 through CASE-41.

## CASE-11: `$CLAUDE_PLUGIN_ROOT` not available in the Bash tool
- **Symptom**: `/agenv:patch` fails — the variable is empty when a slash command runs.
- **Fix**: `~/.claude/agenv-hooks/root` and its Codex twin locate hook repair for commands and skills. A heal or install observer points each at that host's newest real agenv install; a replayed hook from a restored root cannot roll it back.

## CASE-06: installed_plugins.json v2 format
- **Symptom**: The scanner finds zero plugins and every check passes vacuously.
- **Root cause**: v2 wraps plugins under `{"version": 2, "plugins": {...}}`, which the old `": [` pattern match did not see.
- **Fix**: `src/hooks/hosts.mjs` parses the file and branches on `version`, so both layouts — and a minified file — work.

## CASE-12: Multiple cached plugin versions
- **Symptom**: Patching one version doesn't fix the active one.
- **Root cause**: The cache holds several version directories; only the one listed in `installed_plugins.json` is active.
- **Fix**: Enumeration reads `installed_plugins.json` for active install paths, never the cache directory listing.

## CASE-28: Codex plugins ship Unix-only hook commands
- **Symptom**: A Codex plugin hook works on macOS/Linux but fails on Windows when the command calls `bash`, a `.sh` file, or a plugin-root script with no Windows dispatch path.
- **Root cause**: A Codex hook entry may define a portable `command` and an optional `commandWindows`. Plugins shipping only `command` still rely on Unix shell behavior.
- **Fix**: The same engine with a different host descriptor. `src/hooks/hosts.mjs` enumerates Codex plugins via `codex plugin list --json`, then reads each manifest's declared hooks path — a string **or an array**, one file per event being the idiomatic layout. Patching leaves `command` untouched and adds `commandWindows` pointing at `_codex_hooks/run-hook.cmd` with backslashes, prefixed `cmd /c` (CASE-31). Backups go to `hooks.json.codex-agenv-hooks.bak`. Python hooks get the same functionally probed absolute interpreter as CASE-09, and verification runs the identical issue-type vocabulary.
- **Windows note**: `codex` on Windows is a `.cmd` shim, which `spawnSync` cannot execute directly — enumeration goes through `cmd.exe /d /s /c` with a fixed command string, so there is no injection surface.

## CASE-33: Codex stops dispatching a hook whose manifest changed, and says nothing
- **Symptom**: after a hook repair upgrade, Codex runs no hook repair hook at all — no announcement, no heartbeat line, no error, and no warning that anything was skipped. Claude Code on the same machine keeps healing normally.
- **Root cause**: Codex gates hook dispatch on a hash it recorded when the hook was first trusted, kept per event in `config.toml` under `[hooks.state."<plugin>@<marketplace>:<hooks file>:<event>:0:0"]`. Any edit to the shipped manifest invalidates it, and an **untrusted hook is skipped silently** rather than refused. Measured on codex-cli 0.150.1 in a clean `CODEX_HOME`: with `--dangerously-bypass-hook-trust` the SessionStart hook fires; without it, zero hook lines and no diagnostic. `codex plugin` has no trust subcommand, so that flag is the only escape a user has.
- **Ruling**: hook repair never writes `trusted_hash`. A repair tool that can grant itself hook trust is a supply-chain hole, and repairing Windows does not make the write something else. **Diagnosis, never privilege** — and because the next session to meet this symptom will reach for exactly that write, the gate gets it, not a sentence here: no shipped module may name `trusted_hash` or `hooks.state`, and the one module that names `config.toml` cannot write.
- **Reporting**: one manifest change invalidates **both** Codex entries at once, so hook repair cannot report its own untrust from inside its own Codex hooks. The surfaces that survive carry it instead: `patch` and `status`, which a person runs directly, and the Claude Code SessionStart hook, which heals both hosts from the one host still dispatching.
- **Rejected**: re-deriving the hash so a heal could re-trust itself. It is the wrong thing to want, and it is not available either — sha256 over the command string, over `commandWindows`, over the hook object, over the manifest bytes, and over file-plus-event-key all miss.
- **Note**: a host's trust policy is not a Windows defect, so this adds **no issue type**.

## CASE-37: an installer swapped a skill folder, and an open session could not read its SKILL.md
- **Symptom**: an open Codex session reports `C:\Users\<user>\.agents\skills\<skill>\SKILL.md: failed to read file (os error 2)` when it lists or calls a skill. Measured 2026-12-02 (KST): `npx skills add` deleted and rewrote 18 skill folders under `~/.agents/skills` between 09:21 and 09:23, and a session that had listed them at its start read `design-taste-frontend/SKILL.md` inside that window; by 10:1x every folder held its SKILL.md again.
- **Root cause**: a host lists the skill folders once, at session start, and opens a SKILL.md by that path later. An installer that replaces a folder by deleting it and writing it again opens a window where the path is gone; one that stops halfway, or removes a skill from one skills root while the same skill stays installed in another, leaves the path gone. Not a hook defect: the hooks are all healthy.
- **Fix**: every heal records the skill folders its host lists (Claude Code `~/.claude/skills`, Codex `~/.agents/skills` and `~/.codex/skills`) in `skills.json` in its state directory, kept 7 days like `roots.json`. Every heal and every `patch` then links a recorded folder that lost its SKILL.md (removed whole, left empty, or a link whose target is gone) to the same skill still installed in any of those roots, with a junction to that install's real folder. A skill installed in no root any more was removed on purpose and stays removed; a folder still holding files is someone's work or an install in progress and is left alone. `status` and `patch` list a `missing skill`, `emptied skill` or `dangling skill` and never print `healthy` while one is listed.
- **Plugin ownership**: a missing loose skill can have a candidate in the other host's skills directory while an enabled plugin of its own host already supplies it ([CASE-52](./retirement.md)). Linking that candidate publishes a second installation. Check the enabled plugin catalogue only when a loose skill is about to be restored, reuse the read for hook repair, and forget the missing path when the plugin supplies the skill. If the catalogue is unreadable, defer the loose repair. An existing loose directory is left to its installer or owner.
- **Limit**: the window of a delete-then-write swap itself is shorter than the gap between two heals, so a read inside it still fails; the repair covers a path that stays gone. The installers this repository's owner writes swap a folder by writing the new one beside it and renaming it into place (show-me-the-env `scripts/link-skills.mjs`), which shrinks the window to two renames; `npx skills add` is outside hook repair.
- **Note**: adds **no issue type**; the repair prints one `restored skill` line and counts in `restored` in the heartbeat.

## CASE-13: Plugin update overwrites patches
- **Symptom**: A plugin update — notably a mid-session `/plugin` bump — reinstalls `hooks.json` un-patched, so the patch is lost and the hooks break again.
- **Fix**: Two triggers re-patch automatically: **SessionStart** at the start of every session, and **UserPromptSubmit** on the next prompt after a plugin's hooks change (CASE-26).
- **Mid-session caveat**: both triggers edit `hooks.json` on **disk**, but Claude Code has already loaded the hook config for the running session, so the fresh patch applies on the **next** session or immediately after [`/reload-plugins`](https://code.claude.com/docs/en/plugins-reference), which reloads hook/MCP/LSP config from disk without a restart. It reloads *config* only and does not re-fire SessionStart, which is why the per-prompt guard exists (CASE-26).

## CASE-14: Hand-patched files give a false impression
- **Symptom**: Works on the developer's machine, fails on everyone else's.
- **Root cause**: A manual fix bypasses the pipeline, so the pipeline itself was never exercised.
- **Fix**: Never repair a machine by hand. Reproduce as a fixture, fix the pipeline, let the fixture prove it.
