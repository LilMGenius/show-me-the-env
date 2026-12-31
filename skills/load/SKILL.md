---
name: load
description: "Bring this machine to the person's own saved agenv profile (new machine, reinstall, catching up after the profile changed elsewhere), including a preview-only look at what loading would change and getting a missing agenv engine in place first. Also use when someone asks to undo or roll back an earlier agenv load. Not for saving this machine into a profile (save), starting one (init), a published environment (adopt) or a health check with no intent to change anything (doctor)."
metadata:
  short-description: Load an agenv profile onto this machine after review
---

# Load

Load makes this machine match a profile folder. The person sees this machine's whole plan first, approves that exact plan, and only then does anything change. Load never writes into the profile.

## 1. Engine

- Follow [Find the engine](https://github.com/LilMGenius/show-me-the-env/blob/main/references/install.md#find-the-engine): check `agenv --help` first, then the prefixes it names. Use the command prefix whose help check exited 0 for every load and verification call. If none succeeds, stop before any load.
- Use only a route the install reference names and the person agreed to. Never use an npm package other than show-me-the-env, an anonymous clone, a raw or release URL, or an `agenv` binary found elsewhere on disk, and never write your own stand-in.
- Check the supplied file before you install from it. A real npm tarball is gzip data. A tiny file that starts with `<!DOCTYPE` or `<html` is a saved sign-in page.
- If the agreed route fails, stop and report what you tried and why it failed. Then list the other routes from the install reference: a fresh copy of the file, the release-candidate folder (its `install.ps1` or `install.sh` checks every file against `SHA256SUMS`), or the checkout via `gh repo clone` with their own GitHub sign-in. Ask before you try any route they did not agree to.
- Do not stand in for the engine by reading `manifest.json` by hand and calling that a preview. Say plainly that no preview could be produced and that nothing changed.

## 2. Profile

- The profile comes from the person, or else from `AGENV_DATA_ROOT`. If they name a folder, use theirs. If neither exists, ask. Never guess one.
- When the default is set and they mean "my usual profile", just use it. Don't ask, and don't add doubts about whether it is the right folder.
- The application's own checkout is never a profile, even when it sits in the working folder. You can tell it apart because its `manifest.json` has `command`, `dataRootVariable` and `profileLayout`. A profile's `manifest.json` has `files`, `dirs` and `tools`.
- In your reply, name the resolved absolute path of the profile, not just the variable, and say where it came from.
- Don't pull, edit or commit the profile. If it is a git checkout, you may read its current commit.

## 3. Preview

Only if the person explicitly requests sign-in recovery, add `--recover-login` to the Windows preview. Show `plan.recoverLogin` alongside the restore actions. Use the returned approval command unchanged, even if only sign-in remains. The person approves each required provider prompt on their desktop. Report `loginRecovery` per session. Codex and Claude Code use their own status commands. Verify project access separately. For `browserRecovery`, use its local `open` or `check` arguments in the intended browser profile. A present extension may still be disabled. Treat exit 3 with a pending review as unfinished and never copy a browser session. If `coverage.complete` is false, restore the missing sources from the saved profile before retrying. [Restore contract](https://github.com/LilMGenius/show-me-the-env/blob/main/docs/CONTRACT.md#provider-sign-in)

- For every tool in the plan, follow [Install routes](https://github.com/LilMGenius/show-me-the-env/blob/main/references/install.md#install-routes) for destination selection. Never replay a discovered profile path as an install override.

Run `agenv load --data-root <dir> --json`. It changes nothing. Exit 3 means there is a plan to approve. Exit 0 with status `satisfied` and no actions means the machine already matches: say that nothing needed to change and that nothing changed, and stop. Exit 5 with no actions means the machine cannot be called matching: name each entry of `check.missing` (the profile lacks a file it requires) and `check.unread` with its reason, or each setting under `check.unsupported`. Exit 3 with status `needs-restart` has no plan to approve: a Windows restart finishes what `check.restart` names. Exit 3 with status `needs-command` has none either: `check.separate` names a section load leaves to a script of its own, with the command that applies it, which the person runs. A plan can come with one too, so name it whatever the status. Exit 2 means invalid input, for example `no profile manifest.json in data root`.

When the person names a scope (a machine image, "only what this machine needs"), add `--scope <name>`: the plan then holds only what the profile's `scopes/<name>.json` names, its skills copied into `~/.agents/skills`, and `scope.skills` in the JSON is each skill's receipt (set, commit, files, bytes, sha256). A set named `npm:<package>` copies the skills that npm package ships after the scope's npmGlobals step installs it, and its receipt gives the package `version` in place of `commit`; a skill the package lacks fails its own step, naming the path. On Linux and macOS its node and npm tools (codex, opencodex) are agenv's own copies under `~/.local/share/agenv/tools/node/v<pin>`, its npmGlobals items go into that node's prefix, and `scope.tools` gives each one's path, the version it reports and the other copies found, which stay as they were; tell the person about any `warning:` line, which names a copy a new login shell starts instead of agenv's. A scope may name a uv tool with fewer extras than the profile holds (`tidy-lint python=3.11` where the profile has `tidy-lint[yaml] python=3.11`); the plan then shows and installs the scope's spelling. Never pick a scope for them or write one. `--scope` with `--include-secrets` exits 2, and so does a scope naming secrets, signing keys or tasks, an `npm:` set whose package its npmGlobals list does not name at the pinned version, a uv tool naming an extra the profile's item lacks (the extra is named), or an npm tool or npmGlobals item without node on Linux and macOS; [scoped load](https://github.com/LilMGenius/show-me-the-env/blob/main/docs/SCOPES.md) has the rules.

How to read each action:

- `operation` and `target`: an install, update or configure of a tool, or `configure <repo path>` for a file. A prerequisite that a selected tool needs, such as node, shows up as its own install action.
- `requires: none`: a file write in the home.
- `requires: consent`: the action asks for more than writing in the home, typically network access, plus PATH changes, elevation or a service depending on the install route. Approving the digest grants these.
- `requires: blocked`: the action carries `blocked.status`, `code` and `reason`, for example a missing manager, a copy another installer owns, or a version that isn't pinned or isn't offered.
- `requires: unsupported`: the platform doesn't support the action.
- `skillLinks.repositories <owner>/<name>`: clones a repository the profile takes skills from and this machine lacks, and links its skills. The list's `note` names the folder it goes into. A blocked `person-step` names the GitHub sign-in the person has to do, and `folder-in-the-way` names a folder of theirs that load leaves alone. Do neither for them ([skill repositories](https://github.com/LilMGenius/show-me-the-env/blob/main/docs/LISTS.md#skill-repositories)).
- `windowsSettings <name>`: a Windows feature, the Hyper-V boot setting, long paths or winget's tar setting. All of them that need administrator rights share one administrator prompt, which the person answers on their desktop. The list's `note` under `lists` names each setting this machine cannot take with its reason, and each one `waiting for a restart`. Tell the person both. The machine does not match the profile while either remains: `check.unsupported` and `check.restart` name them ([Windows settings](https://github.com/LilMGenius/show-me-the-env/blob/main/docs/LISTS.md#windows-settings)).
- `wsl <version>`: installs WSL without a distribution, or updates it when it is older than the pin, through an administrator prompt of its own. It brings Microsoft's newest WSL, so the result can be newer than the pin. Before an update, tell the person to save work in running distributions, since whether it stops them is unconfirmed. A distribution stays theirs to install.
- `adapterId: desktop-launchers`: one of agenv's own launchers goes on this machine's Desktop. Its `target` is the Desktop path and says whether the launcher is new, replaces an earlier version (a hardlink on Windows, a copy elsewhere) or replaces a shortcut. A blocked one names a Desktop file that differs from every version agenv knows; load keeps it, and the person moves it away to get the launcher.
- `sealedSecrets` steps (`needs-consent`, `person-step`): the profile names a password this computer does not hold. Run `agenv secret set <name> --caller <your name> --what <whose password> --why <reason>` so the person types it into a window that says all three. Never ask for the value in the conversation ([secrets guide](https://github.com/LilMGenius/show-me-the-env/blob/main/docs/SECRETS.md)).
- Nothing runs for a blocked or unsupported action. They still count as failures in the final exit code.
- A profile file's action doesn't show where it lands, or whether it creates a file or replaces one. Look up the action's `repo` in the profile's `manifest.json` to find its `live` path (`{HOME}` is the home folder). Then check whether that file exists.
- For a file that will be replaced, tell the person what they would lose: local sections, keys or servers that the profile copy lacks. Compare structure or hashes. Never print credential values, and don't `cat` files that may hold tokens.
- `secrets/` entries are left out unless `--include-secrets` is given, and that flag changes the plan and its digest. Use it only if the person explicitly asks. Tokens written inside ordinary config files are not covered by this exclusion.
- `--tool-archive <tool>=<file>`, repeatable, installs a tool's planned download from a file the person brought, for a machine that cannot reach that download's host. Use it only with a file they name. agenv checks the file against the sha256 it already carries for that download, never a digest from the profile or from you; that action's line then ends `with its archive from <file>`, and the digest stays the same. Exit 2, with nothing changed, means the value is not `<tool>=<file>`, the file is missing or unreadable, its sha256 differs (both digests are named), the load does not plan that tool or its install is blocked, or its route downloads nothing agenv carries a digest for (the route is named). A tool already at its pinned version leaves the file unused, which the load says in one line and is no error. Two key forms take a list item's file instead, and only when the person names it: `uv:<name>=<wheel>` for a uv tool, or `uv:<name>=<.zip or .tar.gz of wheels>` (a wheelhouse: one wheel of that name and the wheels it needs), which installs it with no package index, and `skills:<source>=<.tar.gz or .zip>` for a skill package (the skill folders the skills CLI would write). agenv carries no digest for those, so the line ends with the wheel's sha256, the wheelhouse's with its wheel names, or each folder's, and the digest changes with the file; the approval must name the same file. Exit 2 also means a wheel of another name, a wheelhouse with no wheel or two wheels of that name or anything but `.whl` files at its top level, or an archive that is not skill folders. Report that message as it stands; never fetch another copy or a digest yourself.

Show the person the whole plan in plain words:

- every file write, marked new or replacing, with its live path
- every desktop launcher, marked new or replacing, with its Desktop path
- every tool install or update with its pinned version, and each prerequisite
- which actions need consent, and for what
- every blocked or unsupported item with its reason
- the digest

If they only wanted a preview, or they decline, stop there and tell them nothing was changed.

## 4. Apply

- Apply only after they accept that plan. Run the preview's `next` array as it stands and add `--json`. It repeats every flag that shaped the plan, and the text preview prints the same command after "to apply this plan run:". Never retype the flags, since one left out names another plan.
- Approval covers exactly the plan shown. When the person wants only some changes, or wants large installs later, preview again with `--pick <item>` or `--defer <item>` (both repeat), naming items as the preview prints them or by group, such as a tool, `packageLists.wingetPackages` or `configs/claude`. Show the changes brought in as needed by another and the ones not applied yet, and get a yes to that plan. Never choose or drop an item without saying so. The next `agenv load` offers the rest.
- If the apply answers exit 3 with "approval does not name this plan; to apply the current plan run: ... --approve <new digest>", the machine or the profile changed and nothing was written. Preview again, show the new plan, and get a new yes. Never pass the new digest on your own.
- Apply right after approval. A settings file whose owning tool is installed or updated in the same load is written without the changed-since-plan check, so local edits made after the preview would be replaced. If the person mentions editing files since the preview, preview again first.
- Keep the default `--jobs 1` unless they ask for more (the range is 1 to 16).
- Never work around a blocked item by installing tools, managers or prerequisites yourself. Never "fix" a conflict by overwriting the file.

## 5. Report

Go through `results` one by one:

- `changed` or `satisfied`: done.
- `conflict`: the file changed after the plan and was kept as it was.
- `failed`: give the summary. An action that depends on a failed one also fails.
- `unsupported`: give the reason. For an unpinned tool, the person has to pin a version in the profile.
- `needs-auth`: give the reason; the person has to sign in or act themselves.
- `cancelled`: the action never started.

`restartNeeded` names what this load turned on that takes effect only after a restart. Tell the person to restart Windows for those settings when it suits them. Never restart it for them.

`check` is what a second reading of the machine found after the load, or the plan itself in a preview. Say the machine matches only when `check.matches` is true. Otherwise name what `differs`, `unread`, `missing`, `unsupported`, `restart` and `leftOut` hold ([what each means](https://github.com/LilMGenius/show-me-the-env/blob/main/docs/LOAD-RESULT.md)). `log` is the file with the run's steps.

Exit codes: 0 all done, 4 conflict, 5 a step failed or the second reading found a difference, a gap or something unread, 130 cancelled. Partial success is reported as partial and never as success. After a failure or cancellation, a fresh preview shows what is left, and any retry needs a new approval.

Then check with read-only commands against the same profile:

- `agenv load --data-root <dir>` should now say nothing to load. Otherwise it lists what is still missing.
- `agenv doctor --data-root <dir>` reports the tools. "no tools selected" there only means the profile lists no tools.
- `agenv doctor --data-root <dir> --readiness` asks the installed agent CLIs about sign-in without reading any credential.

For a Windows profile with GitHub CLI or Vercel, use the same [provider checks](https://github.com/LilMGenius/show-me-the-env/blob/main/skills/save/SKILL.md#provider-checks) after restore. Signing in to each provider is the person's own step. Never read, copy or enter credentials for them.

For Codex, check that each restored user hook has its script on this machine and ask the person to review it in `/hooks`. Existing hook groups and local approval tables stay here. Report an unreadable plugin catalog separately from missing plugins. For Chrome, point out which profile the plan selected and leave store installs to the person. Leave conflicting skill copies and links in place.

Replaced files are recoverable. Each one has a copy under the state root, as described next.

## Undo requests

- No rollback or undo command exists, and the window's History view is read-only. Say so first. Don't present a hand restore, a reverse load or a profile edit as "rolling back".
- The state root is `--state-root`, else `AGENV_STATE_ROOT`. Otherwise it is `%LOCALAPPDATA%\show-me-the-env` on Windows, or `$XDG_STATE_HOME/show-me-the-env` or `~/.local/state/show-me-the-env` elsewhere.
- In `journal/operations.jsonl`, each `intent` line of a run (`runId`) gives:
  - `file`: the live file
  - `before`: the sha256 of the old content. `null` means the load created the file, so undoing it means deleting the file, and no copy exists.
  - `after`: what agenv wrote
  - `copy`: the saved original, under `rollback/<runId>/`
- Confirm with hashes, not by printing the contents: compare the copy against `before`, and the current file against `after`. If the current file differs from `after`, it was edited since.
- Tell the person exactly which files the load changed, where each original copy is, and how to restore it. Offer to copy it back for them. Do it only if they confirm, and never move, delete or add anything inside the state root.
- Warn that the next load will replace the file again unless the profile changes. Changing it means a save, which is a separate decision, and a save refuses files carrying tokens, so inline credentials would have to move out first.
