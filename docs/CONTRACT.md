# Contract

The application root's `manifest.json` defines the command, data-root variable, `agenv-` tasks and scheduler policy, launchers, snapshot defaults and `profileLayout` (allowed files, directories and keys). The separate data root holds a person's `manifest.json`, `configs/` and `secrets/`. Profile scripts require `-DataRoot <checkout>` or `AGENV_DATA_ROOT`. For work beyond declared state, the product calls skills under `~/.agents/skills` without copying them.

## Preconditions

[Install routes](../references/install.md#install-routes) owns what each way of getting `agenv` needs. The native binary needs no Node, Git or PowerShell. The scripts under `scripts/` that run from a checkout need Node with npm, Git and PowerShell 7 (`pwsh`), and `bootstrap.sh` installs PowerShell through Homebrew on macOS and Linux when Homebrew is there.

## Restore sequence

`agenv load` uses `--data-root`, then `AGENV_DATA_ROOT`, then an existing profile at `snapshotDefaults.localPath`. It validates the same manifest in each case and never creates a checkout. The approval command pins the resolved root so an environment change cannot redirect the restore.

`agenv load` reconciles an environment profile with a machine. [Offline file and session bundles](../references/offline-transfer.md) have their own restore command. `scripts/bootstrap.ps1`, which `bootstrap.sh` reaches on macOS and Linux, finds the profile and Node and runs `bin/agenv.mjs load`: `-DryRun` shows the plan and exits 0 once it is made, `-Approve <digest>` applies that plan and `-IncludeSecrets` adds the profile's secrets and signing keys. One plan holds:

1. Each pinned tool through its adapter, and on Windows the current user's hidden `agenv-cli-proxy-api` logon task from the product manifest's `tasks.cliProxyApi` rather than machine-specific XML; its launcher is the product file `tasks.cliProxyApi.launcherSource` names under `launchers/`, copied to the product's own location, so a profile never carries it.
2. Every `env` entry and `pathEntries` item, persisted where supported, and each launcher declared in `desktopLaunchers` on the desktop, picking the file for the running platform; Windows gets a hardlink to the checkout file. A value shaped for one platform declares its counterpart as `<NAME>_POSIX`, and the running platform selects between the pair.
3. Git identity and `gpg.program`. The profile's `git.gpgProgram.windows` is a path of the machine it was saved on. Load uses it where it exists and otherwise the gpg of the target machine, which is git's own `gpg.program`, the one Git for Windows ships in its folder, or the one on PATH, in that order. The plan names the path it will write. When there is none yet and the same load installs Git for Windows, the setting waits for that install and is looked up again. When there is none at all, it is blocked with where load looked. Registered runners keep their own signing state even with `--include-secrets`. Load skips `keyMaterial` entries, the `signingKeys.repo` tree and private key stores, including entries reached through a parent directory. It never schedules a signing import there. On other machines with secrets included, signing key import waits for the key files and any planned `gpg.program` change to succeed. MinGit supplies no GPG executable. The import checks that GPG lists each named secret key.
4. Configuration files and directories, converting only portable `{{HOME*}}` tokens and keeping a rollback copy of each live file it replaces.
5. Every list: npm globals, Claude marketplaces and plugins, each `codexPlugins.remote` plugin the signed-in Codex account lacks (recorded per ChatGPT account rather than in `config.toml`, so this is what keeps them when Codex signs in with another account), each `codexPlugins.marketplace` plugin with its marketplace ([profile lists](LISTS.md#codex-plugins-from-a-marketplace)), skill packages, a clone of each recorded [skill repository](LISTS.md#skill-repositories) this machine lacks, skill links and the Windows skill tasks, the Windows `agenv-omo-shims` task when the profile pins `lazycodex` (the `omoShims.task` list), package lists, VS Code and gh extensions, and [Windows settings](LISTS.md#windows-settings).
6. The programs the person keeps running, from the profile's `keepRunning` list (Programs kept running, below).

For the declared `configs/shell/powershell-profile.ps1` entry at its default live path, `agenv save` reads the current user's Windows Documents folder, including a redirected folder. `agenv load` resolves Documents again on the destination. Open a fresh PowerShell after applying the profile so the shell reads the restored command definitions.

<a id="provider-sign-in"></a>

Without a scope, `--recover-login` checks profile coverage before preview and again before applying. Missing selected sources, even optional declarations absent from this checkout, stop full restore and sign-in with exit code 5. Ordinary loads restore what is there and [name what is missing](LOAD-RESULT.md).

After a restore that finds every selected source, `--recover-login` offers the missing sign-ins. [Sign-in after a restore](SIGN-IN.md) owns what it checks, opens and reports.

Load checks the profile's machine register before planning, including previews without `--include-secrets`. On a registered runner it keeps the local `~/.wslconfig`, OpenCodex route files (`~/.codex/opencodex.config.toml` and `~/.opencodex/config.json`), Git signing settings and CLIProxyAPI account files. A selected Codex `config.toml` carries the profile's explicit top-level string values for `approval_policy` and `sandbox_mode`. The runner keeps its model route, structured policies and other local settings. This applies to scoped loads and loads with secrets. Local Codex plugin changes and the OpenCodex and LazyCodex tool actions that can change Codex settings are also skipped. Leader and unregistered machines use the profile's declared settings. [Machine register](MACHINES.md#the-register-of-machines)

If a sparse checkout omits the register, load reads the skipped file from the profile's own Git index without checking it out or fetching it. A tracked register that is missing without a skip flag, conflicted, unreadable or invalid stops planning. Profiles with no register still work without one.

Derived runtime files and the retirement of the old quota guard task are not in the plan yet; [the roadmap](./ROADMAP.md#powershell-scripts-that-remain) names the script that still does each.

`agenv load --tool-archive <tool>=<file>` installs from a file whose sha256 is the one agenv carries, or, for a list item, the one the plan binds. [Tool archives](TOOL-ARCHIVE.md) owns the forms and exit cases. A uv item spelled `<name> from=<source> python=X.Y` installs with `uv tool install --from <source> <name>`. One spelled `<name>[a,b] ...` installs those extras: `uv tool install <name>[a,b]` from an index, and `uv tool install --from '<name>[a,b] @ <source>' <name>`, the PEP 508 direct reference, from a source or from a single wheel's file URL. A uv tool counts as present by its name alone; the extras it was installed with are not compared.

## Windows game engines and launchers

From the installed package root, run `pwsh -NoProfile -File scripts/engine-installations.ps1` to check Epic Games Launcher, Unreal Engine, Unity Hub, Unity Editor and Blender. The read-only inventory compares registration and file evidence and reports missing programs, duplicates and conflicts. Review the suggested action for each required program. Conflicts or duplicate versions return exit code 1. A registered installation alone does not establish activation or build readiness.

## Runtime chain

- Claude Code connects directly to Anthropic.
- Codex connects to OpenCodex Desktop at the port in the profile's `opencodex.port`.
- OCX's proxy provider and CPA endpoint come from the profile's `opencodex.proxyProvider` and `opencodex.cpaBaseUrl`.
- CPA reads `config.yaml` from `CLI_PROXY_API_HOME` and authentication files from `~/.cli-proxy-api`.
- The Windows CPA task uses a logon trigger and the manifest's `999/PT1M` failure-restart policy. `PT1M` is not a periodic timer. OpenCodex Desktop is a separate client/runtime surface and is detected, not installed as a scheduled service.

The launchers are under `launchers/`. Windows invokes the scheduled task; macOS/Linux execute the CPA binary directly. Both resolve `CLI_PROXY_API_HOME` at runtime and contain no release-specific absolute path.

The `cli-proxy-api` adapter reports a stop, update or uninstall as done only from a process list, port and startup entry it read. A read that fails ends the operation as failed with its reason, and an update reads what is running before it changes the selected version. A running `cli-proxy-api.exe` whose command line Windows hides, as it does for a program with more rights than the terminal, cannot be told from agenv's own, so stop, update and uninstall fail naming its pid and ask for an elevated terminal. An uninstall whose startup entry cannot be removed keeps the installed files that entry starts.

One owner decides which program the `agenv-cli-proxy-api` startup entry runs, and the entry itself says who that is. An entry that starts the adapter's shim is the adapter's: `agenv update`, `scripts/repair-service.ps1` and live verification ask the adapter (`scripts/cli-proxy-service.mjs`) and leave the release-folder launcher out. An entry that starts anything else, such as that launcher, stays with it, and the adapter neither replaces nor removes it. To move the service to the adapter, remove that entry first. With no entry, the service is the adapter's once it installed a version, unless `CLI_PROXY_API_HOME` holds a release of its own. Live verification reports what the next sign-in starts and whether the port answers now as separate checks.

The Claude quota guard is no longer a product task: its script, its scheduled task and its alerts moved to the machinekit skill, which registers `machinekit-quota-guard` with its own repair script. `scripts/retire-quota-guard-task.ps1` removes the `agenv-quota-guard` task and the guard copy this product installed (`tasks.retiredQuotaGuard` names both); run it by hand on a machine that still has that task (agenv load does not yet), and `verify.ps1 -Mode Live -HostChecks` fails while that task or copy remains. It leaves the guard's state folder, its log and `launchers/cli-proxy-api-quota.cmd`, which the new task reads.

The profile's `pingAdmin` section keeps the ping-admin watcher running through `tasks.pingAdminWatch`; `scripts/repair-ping-admin-watch-task.ps1` registers it and `verify.ps1 -Mode Live -HostChecks` fails while it is missing or differs ([MACHINES.md](MACHINES.md#the-ping-admin-watcher)).

## Programs kept running

The profile's `keepRunning` list of background programs, the tasks `agenv load` registers for it, what `agenv save` adds and how live verification checks it are owned by [KEEP-RUNNING.md](KEEP-RUNNING.md).

## Desktop launchers

`agenv load` puts platform entries from the product's `desktopLaunchers` catalog on the Desktop. [Desktop launchers](MAINTENANCE.md#desktop-launchers) owns the target folder, which copy an entry runs, what load replaces and how an npm update relinks it.

## Scoped load

`agenv load --pick <item>` applies only the named changes, and `--defer <item>` leaves the named ones for a later load; both repeat. An item is a name the preview prints, or its group: a tool or adapter id, a list or its parent, or a folder of profile files. A picked change brings every change it depends on, shown as needed by it, and a change that depends on a deferred one is deferred with it. When both name a change, it is deferred. The choice is part of the plan, so its digest approves only that choice, and a name no planned change carries exits 2. The preview lists what is not applied yet, and the next `agenv load` offers it again. [`src/load-selection.mjs`](../src/load-selection.mjs) owns the rules.

`agenv load --scope <name>` restores only what the profile's `scopes/<name>.json` names; [SCOPES.md](SCOPES.md) owns its rules. On Linux and macOS a scoped node, and each scoped tool its npm installs, is agenv's own copy at the profile's pin under `<home>/.local/share/agenv/tools/node/v<pin>`, present only when that copy reports the pin, and the scope's npmGlobals items go into that node's prefix; every other copy on PATH is reported and left as found, and a scope naming an npm tool or an npmGlobals item without node exits 2 ([own copies](SCOPES.md#own-copies-on-linux-and-macos)). A skill set named `npm:<package>` copies that package's `skills/<name>` folders after the scope's npmGlobals step, which must name the package at the version the profile pins, else the scope exits 2; a skill the installed package lacks fails its own step with its path ([npm skills](SCOPES.md#skills-an-npm-package-ships)). A scope's `packageLists.uvTools` item may name fewer of a profile item's extras, and the load then installs only those ([uv tools](SCOPES.md#uv-tools-with-fewer-extras)).

## Scheduled operation verification

The operator who registers a task records its expected result, due time, durable launcher path and the person who will check its receipt. At handoff the receiving operator takes that check. For a Windows one-shot, inspect the exact task with `Get-ScheduledTaskInfo -TaskName <name>` after its due time and compare the application receipt with the promised result. An exit code of 1 identifies a failure but does not contain its cause. Capture stderr to a durable file when registering the action. Before retiring a spent registration, export its XML, preserve its result and verify the task name is absent afterward. Recover a failed destructive action with a read-only preview and the original authorization condition.

Every repair script tells a task that is not registered from a lookup Windows refused. A refused lookup stops the script with its reason before it writes, and it never prints PASS for it. A task that is switched off, or has a trigger switched off, fails its check, and the repair registers it again.

Load starts Windows' own programs from the folder `SystemRoot` or `windir` names, whichever drive that is. When neither is set, scheduled tasks and the CLIProxyAPI service fail with that reason.

## Snapshot boundary

`agenv save` captures hand-edited settings and the lists it reads from this machine, never files an install recreates. It refuses key stores, private keys and tokens in ordinary settings, and writes `secrets/` only with `--include-secrets` into a repository GitHub reports private. With no data root it uses the product manifest's `snapshotDefaults`. [What a save writes](SNAPSHOT.md) owns each rule.

### Profile tags

Every commit on a profile repository's default branch gets a `v<YY>.<MMDD>.<HHMMSS>` tag from its push: a workflow in the profile repository runs `agenv tags sync`, which also keeps only the newest `snapshotTags.keep` such tags. `agenv save` commits and pushes only. [TAGS.md](TAGS.md) owns the rules, the keys, the workflow and `agenv tags`.

## Verification

Run `pwsh -NoProfile -File ./scripts/verify.ps1 -Mode Repo` for product integrity: layout, package boundary and regression suites. Add `-DataRoot <checkout>` to check the snapshots declared by that profile. Run `verify.ps1 -Mode Live -DataRoot <checkout>` after `agenv load` to compare the named profile with the machine using the same load plan. It exits 0 when the [profile matches](LOAD-RESULT.md), 3 when the plan has changes or a restart is pending, 1 when a required snapshot is missing and 5 for anything unread or not possible here. The preview needs no approval and uses the default load scope, which excludes secrets. Use `-HostChecks` to add host diagnostics such as scheduled tasks, Windows PATH hygiene and HTTP health for the proxy services selected by the profile. File comparisons still use the load plan, including platform-specific paths and omitted fields. After an intentional machine-side change, use the reviewed `agenv save` plan to update the profile.

The repository must not contain account-specific absolute home paths. Portable config paths use `{{HOME*}}` tokens; concrete paths are allowed only when they describe a restored mechanism rather than machine identity.

`-HostChecks` also reads the omo command shims, the OpenCodex route after a restart and the Windows Update restart guard. [Host checks](MAINTENANCE.md#host-checks) owns what each one requires.

### Codex drift after restore or upgrade

Verify the ChatGPT desktop native host against the installed client, the MCP OAuth callback and each intended Slack workspace, the plugin version and cache used by a new session, and the Codex app-server daemon's launch identity and sign-in. A working CLI does not prove the desktop route, and a plugin listing does not prove authorization. Do not copy `auth.json` between accounts, daemons or machines. Follow [Codex drift recovery](./MAINTENANCE.md#codex-drift-recovery) for the check and repair order.

## Platform coverage

A check that passes on one platform does not prove the side effect landed on another. [Support](../references/support.md) owns what was verified per tool, operation and platform, with Windows 11 and Ubuntu 24.04 proven on clean guests and macOS on none. This table covers the checkout's checks and the restore effects no support cell holds.

| Surface | Measured | Where |
| --- | --- | --- |
| `verify.ps1 -Mode Repo`, `bootstrap.ps1 -DryRun` against the synthetic profile in `test/fixtures/profile` | yes on Windows, Linux and macOS | the `verify` workflow, last on Windows and Ubuntu in run 48644462961 (2026-12-10) and on macOS in run 47743745894 (2026-12-07, 5e51559) after weekly run 47709248212 failed that day; [the workflow is off since](../AGENTS.md#workflows) |
| `.sh` and `.command` syntax | yes on Linux and macOS | the same runs |
| `verify.ps1 -Mode Live -HostChecks`, scheduled tasks, a profile's `pathEntries` and `env` values reaching a new shell | yes on Windows only | the capture machine |
| Settings written by an approved load, tools installed and found by a fresh login shell, a service registered with systemd | yes on Linux, on a clean Ubuntu 24.04 guest | the [platform row](../references/support.md#platforms) and the Linux cells of tools such as `node`, `grok-build` and `cli-proxy-api` |
| A profile's `pathEntries` and `env` values reaching a new shell on Linux, and its Desktop launchers | no | no receipt names them |
| Any side effect of a real restore on macOS, `.command` double-click and its elevation prompt among them | no | no clean macOS guest exists |

Treat every row marked no as unverified until a run on that platform says otherwise.

## Failure gates

### Working directories on Windows

Use a persistent per-user directory outside the OS temporary tree for an installed worktree that must survive cleanup or serve a later operation. Before trusting an existing installation, resolve and run the required tool in that tree; a surviving directory or launcher alone cannot establish that its package files remain. When retiring a worktree, check the repository registration and the exact directory separately. If Git released the registration but files remain, record their path and inspect them for untracked work or open handles before disposal. Leave system cleanup settings to the machine owner.

### Maintenance and source links

The repository kit, desktop launcher links, omo shim repair and Codex hook diagnostics are in [Maintenance and source links](./MAINTENANCE.md). Global npm, bun and CPA maintenance is in [Package maintenance](./UPDATES.md#package-maintenance).

### Updates, lifecycle replay and skill links

[Updates](./UPDATES.md#lifecycle-replay) covers replaying a failed update or rebuild and checking the executable and its consumers, and [Skill links](./SKILL-LINKS.md) covers linking skill sources locally and on runners.

### Language servers

[Language servers](./LANGUAGE-SERVERS.md) owns the shared client configuration, MCP recovery, the omo LSP daemon and live diagnostic checks.

## Runtime boundary preflight

The order to follow before downloading review tools, copying credentials or dispatching a review, the Windows-hosted provider from WSL and complete review evidence are in [`RUNTIME-PREFLIGHT.md`](./RUNTIME-PREFLIGHT.md).
