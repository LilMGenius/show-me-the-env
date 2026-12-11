# Contract

show-me-the-env keeps two roots apart. The application root is this repository: its `manifest.json` is the product manifest, owning the command name, the data-root variable, the `agenv-` task identities and scheduler policy, the desktop launchers, snapshot defaults and `profileLayout`, the catalog of files, directories and keys a profile may carry. The data root is one person's `.agenv` checkout: its own `manifest.json` (values, paths, packages, files, directories, derived artifacts), `configs/` and `secrets/`. Every script that reads a profile takes `-DataRoot <checkout>` or the `AGENV_DATA_ROOT` variable and stops when neither names one; nothing reads a profile from the application root. This document owns the restore, snapshot, and verification procedure.

## Preconditions

- Windows uses PowerShell 7 (`pwsh`), not Windows PowerShell 5.1.
- macOS/Linux use bash or zsh plus PowerShell 7. The POSIX entrypoint installs PowerShell through Homebrew when possible.
- Node.js, npm, and Git are required.

## Restore sequence

`bootstrap.ps1` runs these stages in order:

1. Check prerequisites.
2. Install the manifest's global npm packages.
3. Resolve every `env` entry, persist it where supported, update PATH with `CLI_PROXY_API_HOME`, and install each launcher declared in `desktopLaunchers` on the desktop, picking the file for the running platform; Windows gets a hardlink to the checkout file. A value shaped for one platform declares its counterpart as `<NAME>_POSIX`, and the running platform selects between the pair.
4. Apply Git identity and GPG signing configuration; import the public key before the secret key.
5. Restore configuration files, converting only portable `{{HOME*}}` tokens and preserving existing files as `.show-me-the-env.bak`.
6. Restore configuration directories and, on Windows, register the current user's hidden `agenv-cli-proxy-api` logon task from the product manifest's `tasks.cliProxyApi` rather than machine-specific XML; its launcher is the product file `tasks.cliProxyApi.launcherSource` names under `launchers/`, copied to the product's own location, so a profile never carries it. The other programs the person keeps running follow the profile's `keepRunning` list (Programs kept running, below), which `agenv load` applies.
7. Install Claude marketplaces and plugins, and add each `codexPlugins.remote` plugin the signed-in Codex account lacks. Those are recorded per ChatGPT account rather than in `config.toml`, so this step is what keeps them when Codex signs in with another account.
8. Install declared skill packages for detected agent homes.
9. Recreate derived runtime files and detect the declared desktop clients. OpenCodex Desktop owns the OCX runtime; bootstrap does not install or start the legacy OCX service.

Use `-SkipInstall` to omit package and plugin installation, `-SkipSecrets` to omit authentication and signing-key restoration, and `-DryRun` to print the complete plan without changing the machine.

## Runtime chain

- Claude Code connects directly to Anthropic.
- Codex connects to OpenCodex Desktop at the port in the profile's `opencodex.port`.
- OCX's proxy provider and CPA endpoint come from the profile's `opencodex.proxyProvider` and `opencodex.cpaBaseUrl`.
- CPA reads `config.yaml` from `CLI_PROXY_API_HOME` and authentication files from `~/.cli-proxy-api`.
- The Windows CPA task uses a logon trigger and the manifest's `999/PT1M` failure-restart policy. `PT1M` is not a periodic timer. OpenCodex Desktop is a separate client/runtime surface and is detected, not installed as a scheduled service.

The launchers are under `launchers/`. Windows invokes the scheduled task; macOS/Linux execute the CPA binary directly. Both resolve `CLI_PROXY_API_HOME` at runtime and contain no release-specific absolute path.

The Claude quota guard is no longer a product task: its script, its scheduled task and its alerts moved to the machinekit skill, which registers `machinekit-quota-guard` with its own repair script. `scripts/retire-quota-guard-task.ps1` removes the `agenv-quota-guard` task and the guard copy this product installed (`tasks.retiredQuotaGuard` names both); `bootstrap.ps1` runs it, and `verify.ps1 -Mode Live` fails while that task or copy remains. It leaves the guard's state folder, its log and `launchers/cli-proxy-api-quota.cmd`, which the new task reads.

The profile's `pingAdmin` section keeps the ping-admin watcher running through `tasks.pingAdminWatch`; `scripts/repair-ping-admin-watch-task.ps1` registers it and `verify.ps1 -Mode Live` fails while it is missing or differs ([MACHINES.md](MACHINES.md#the-ping-admin-watcher)).

## Programs kept running

The profile's `keepRunning` list names each background program the person keeps running across reboots, one object per program (`schemas/profile-manifest.schema.json`):

| Field | Meaning |
| --- | --- |
| `id` | Lowercase words joined by hyphens; the program's task is `agenv-<id>`. |
| `start` | The command that starts it, program first. The program is a bare name, an absolute path or a `{HOME}` path; a bare name is resolved to its absolute path when the task is written, so the logon PATH never decides it, and `{HOME}` expands like every other profile path. |
| `health` | Optional command that exits 0 while the program answers. |
| `ownedBy` | The service or task that already keeps the program running (a Windows service, the program's own restart task). Such an entry has no `start`: agenv never registers a second copy and only runs its `health`. |

| `replaces` | Optional names of hand-made tasks the entry takes over; `agenv load` deletes each only after `agenv-<id>` is registered and its `health` answers. |

A profile that keeps ima2, BrowserSkill and Tailscale up gives ima2 a `start` (one `agenv-ima2` logon task, written once) and gives `bsk` (its `agenv-bsk-daemon` task) and `tailscale` (its Windows service) an `ownedBy` and a `health`: load registers nothing for those two, and `verify.ps1 -Mode Live` prints one line for each of the three and fails the one whose `health` does not answer. A `start` entry cannot take a task name the product registers itself (`tasks.*.taskName`, `agenv-bsk-daemon`); it is refused as `entry-invalid`.

On Windows `agenv load` makes each entry with a `start` the hidden current-user logon task `agenv-<id>` (`src/platform/keep-running.mjs`): `wscript.exe` runs the product launcher `launchers/keep-running.vbs`, installed where `tasks.keepRunning.launcher` names, which starts the command with no window (a `start` word therefore cannot hold a double quote). The policy is `tasks.cliProxyApi`'s: `999/PT1M` failure restart, runs and keeps running on battery, no time limit. Task Scheduler's own failure restart starts again only a task that failed to start, not one whose program exited with a code other than 0 (measured 2026-12-05 on a runner: last result 1, no restart in 160 seconds), so the launcher applies the same count and interval itself: a program that exits 0 is done, any other exit starts it again one interval later, up to the count. The task keeps the policy for a task that fails to start, and the principal is the person registering it at least privilege, so no administrator right is needed, and the description `agenv keepRunning <id>` marks it as this list's. A registration that already matches is not written again; one that differs in its action, trigger, restart, battery or time-limit settings is written over with `schtasks /Create /XML`. When `health` does not answer, load starts the task and waits up to 30 seconds for it. A task the list marked whose entry left the profile, or now names an `ownedBy` owner (a program whose own service took over), is ended, so its launcher starts the program no more, and unregistered; a program the launcher already started keeps running until it ends or the person stops it; `keepRunning: []` unregisters every one, and a profile without the key leaves them alone. No task the list did not mark is read or touched, except the ones an entry `replaces`.

On macOS and Linux an entry with a `start` is reported unsupported: agenv has no tested launchd agent or systemd user unit with a failure restart for it, so the person keeps it running with their own and names that owner in `ownedBy`. An `ownedBy` entry is checked on every platform.

`agenv save` keeps the declared entries as written and adds one entry for each marked `agenv-<id>` task the profile lacks, with the command its task runs and home paths written as `{HOME}`; it never makes an entry from any other scheduled task and runs no health command. `verify.ps1 -Mode Live` runs `scripts/keep-running-check.mjs`, which fails while an entry's task is missing or differs, a `health` does not answer, or a marked task outlives its entry.

`agenv run --routes` holds one lock per settings file under the state root, so it can be a `keepRunning` entry and still run once: a second copy, such as the logon task beside a hand-started one, exits with code 75 before it opens a port, a tunnel or a log line, and the task's failure restart starts it again each minute until the first copy ends.

## Desktop launchers

`agenv load` puts each `desktopLaunchers` entry for the running platform on the Desktop: the account's known folder on Windows, redirected ones included (`<home>\Desktop` for a run on another home), the `user-dirs.dirs` folder on Linux, `~/Desktop` on macOS, and none where no Desktop folder exists. Windows gets a hardlink to the launcher file of the agenv that runs the load, macOS and Linux an executable copy. An entry already in place, or a `copy-desktop-launchers.ps1 -Shortcut` wrapper running it, plans nothing. A shortcut to the launcher, another wrapper, or a file holding its current bytes, a version this machine's agenv installed (a journal receipt) or one the checkout committed is replaced; any other file is a blocked conflict naming it. Each change is an owned write, a Desktop file changed after the plan is a conflict, and no launcher is run.

The link target is the product copy that runs the load, an npm global install included: `agenv-update-all.cmd` finds the product through its hardlink's other name and runs the `scripts/maintain.ps1` beside it, which the package ships, so a copy kept elsewhere would leave it nothing to run. An update that rewrites the product's files severs the link; `agenv-update-all.cmd` then says so, and the next `agenv load` relinks it, the old bytes being a version agenv installed. With two copies, such as a checkout and an npm install, launchers follow the copy that ran the last load.

## Scheduled operation verification

The operator who registers a task records its expected result, due time, durable launcher path and the person who will check its receipt. At handoff the receiving operator takes that check. For a Windows one-shot, inspect the exact task with `Get-ScheduledTaskInfo -TaskName <name>` after its due time and compare the application receipt with the promised result. An exit code of 1 identifies a failure but does not contain its cause. Capture stderr to a durable file when registering the action. Before retiring a spent registration, export its XML, preserve its result and verify the task name is absent afterward. Recover a failed destructive action with a read-only preview and the original authorization condition.

## Snapshot boundary

Snapshot only hand-edited configuration and the four hand-edited Codex agents listed by the manifest. Do not snapshot files recreated by installation: skill packages, generated agent directories, plugin scripts, Paperthin runtime files, OCX service wrappers, or the model-picker cache. Their source and recreation command belong under `manifest.json > derived`. The machine a snapshot runs on is the source of truth for every inventory list the manifest keeps, so `snapshot.ps1` makes `npmGlobals`, `codexPlugins.enabled`, `codexPlugins.remote` and `claudePlugins.enabled` match it both ways: a version that moved is re-pinned, a package or plugin removed here leaves the list, and an optional file or directory no longer on the machine leaves `configs/`; a required one that is gone fails the snapshot until it is restored or its entry removed.

Snapshot defaults (repository name, provider fallback, local checkout, visibility) are read from the product manifest's `snapshotDefaults`, and secrets are excluded unless `$save` receives explicit confirmation.

`agenv save` refuses key stores, private keys and `identity.json`/`logins.json` records by what they are, secrets included or not, with one opening a person declares in their own profile manifest: a `files` or `dirs` entry under `secrets/` marked `keyMaterial`, a `held` record they keep in the data root itself (an identity or login register; a `.local` name cannot be held), and `signingKeys` (`repo` under `secrets/` and the fingerprints), whose public keys and owner trust gpg exports while the secret key files travel as a `keyMaterial` entry over `~/.gnupg/private-keys-v1.d`, still protected by their passphrase. Each needs `--include-secrets`, and a save that would write any `secrets/` path is refused with nothing written unless GitHub reports the data root's `origin` private; a public or internal remote, no remote and a `gh` that cannot answer all refuse. A save commits only the paths it wrote and `manifest.json`, so a local-only file in the checkout stays local. `agenv load --include-secrets` writes the key files, then imports the public keys and owner trust and fails unless gpg lists every named secret key.

### Profile tags

An approved save into the snapshot repository (no `--data-root` and no `AGENV_DATA_ROOT`) commits and pushes, and the commit it makes is tagged `YYYYMMDD-HHMMSS`: the second the commit was made, zero-padded, in the profile's time zone. The tag is pushed to `origin` right after the branch. A save into a named data root writes files and commits nothing, so it makes no tag; tag a commit made there by hand with `agenv tags create`. A save that changed nothing commits nothing and makes no tag. Tags are lightweight and never signed, so tagging never asks for a key. show-me-the-env's own release tags (`v0.x`) belong to this repository and are unrelated.

A second save within the same second, or any save whose second already names a tag here or on `origin`, is dated one second later, and its tag with it. Every save keeps its own tag, a tag's name always equals its commit's time, and names stay in commit order.

After tagging, the save keeps only the newest `snapshotTags.keep` tags whose names match `^\d{8}-\d{6}$`, newest by name, which is time order, and deletes the older ones here and on `origin`. It counts the tags here and on `origin` together, so machines that save into one profile converge on the same set. A tag with any other name (`v1`, `image-2026-12`) is never touched, which is how a person keeps one for good.

| Key in the profile's `manifest.json` | Default | Meaning |
| --- | --- | --- |
| `snapshotTags.keep` | 30 (the product manifest's `snapshotDefaults.tagKeep`) | How many of the newest tags are kept. A whole number of at least 1; anything else stops every command that reads the profile with exit 2 naming the key. |
| `snapshotTags.timeZone` | the zone of the machine that saves | The IANA zone names are written in, such as `UTC` or `Europe/Berlin`. A zone the runtime does not know exits 2 naming the key. |

The keys live in the profile manifest rather than in a per-machine file under the state root because retention acts on the shared `origin`. Every machine that saves into a profile must keep the same number, or the one with the smallest number deletes tags the others keep, and must name tags in one zone, or the names stop sorting in time order. Set `timeZone` once machines in different zones save into one profile. Changing a key is a profile change like any other: commit it, and the next save or `agenv tags` reads it.

`agenv tags` lists every tag of the pattern, newest first, with its commit, its commit time in the zone and whether it is here, on `origin` or both, then the kept number and zone, what `prune` deletes now and what the next save, which adds one tag, deletes. `agenv tags create [--commit <rev>]` tags one commit (default the profile's `HEAD`) with the second that commit was made, here and on `origin`, and prunes nothing, so a tag put on an older commit stays until the next prune or save. `agenv tags prune` deletes the tags beyond `keep`. Both print a preview with a digest and act only with `--approve <digest>`. The data root is chosen as save chooses it. Exit codes: 0 listed, done, or nothing to do; 2 an invalid key, word or commit, or a data root that is not the top of a git repository; 3 a preview awaiting approval or a digest that is not the current preview's; 4 the name is already held by another commit made in the same second; 5 a git step failed.

A machine image built from a profile picks one tag and records its commit hash: retention deletes the tag once `keep` newer ones exist, while the commit stays in the profile's history.

## Verification

`verify.ps1 -Mode Live` checks every omo installer-marked command shim in `CODEX_LOCAL_BIN_DIR` (default `~/.local/bin`) for broken quote comparisons and missing or unparseable targets, including the runtime wrapper and retired component names; on Windows it also runs `ulw-loop.cmd help` (falling back to `omo-agent-toolkit.cmd help`) with NUL stdin and a 20-second timeout.

Run `pwsh -NoProfile -File ./scripts/verify.ps1 -Mode Repo` for product integrity: layout, the product manifest, the package boundary (`scripts/package-check.mjs`: the `npm pack --dry-run` payload equals `packaging/allowlist.json`, and no payload file or past commit holds a `configs/` or `secrets/` path, a symlink, a home path, a private key, a token or a planted canary) and the regression suites. Add `-DataRoot <checkout>` to check that profile's snapshots; `-Mode Live`, which requires a data root, adds machine parity and HTTP status checks, and on Windows fails a user PATH entry inside the temp folder the profile and the registry name, which only a test or sandbox run that wrote the real registry leaves. After an intentional machine-side change, run `scripts/snapshot.ps1 -DataRoot <checkout>`, inspect the diff, then verify before committing and pushing. Use `-IncludeSecrets` only after the `$save` confirmation.

The repository must not contain account-specific absolute home paths. Portable config paths use `{{HOME*}}` tokens; concrete paths are allowed only when they describe a restored mechanism rather than machine identity.

A machine that runs agent sessions unattended must not be restarted by Windows Update while someone is signed in, since that restart ends every session it hosts. On Windows, `verify.ps1 -Mode Live` fails unless the Windows Update policy key `HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU` holds `AUOptions` 4 and `NoAutoRebootWithLoggedOnUsers` 1 with `NoAutoUpdate` not 1, the combination Microsoft documents for [preventing automatic restarts while a user is signed in](https://learn.microsoft.com/en-us/windows/deployment/update/waas-restart): updates still download and install, and the restart waits for the person, who also gets a non-failing line while a reboot is pending. `scripts/restart-guard.ps1` reads and judges the state and `scripts/restart-guard.test.ps1` plants every unguarded state against it. Deleting that `AU` key, elevated, undoes the guard.

An unattended host also needs restart protection outside Windows Update: check the app store's update/relaunch behavior, power and sleep policy (including on battery), and vendor updaters or scheduled maintenance. Keep security updates enabled; schedule disruptive work for a window with no active sessions, and verify that the declared services and clients recover after an approved restart. Live verification of the Windows Update key does not certify these other controls.

### Codex drift after restore or upgrade

Verify the ChatGPT desktop native host against the installed client, the MCP OAuth callback and each intended Slack workspace, the plugin version and cache used by a new session, and the Codex app-server daemon's launch identity and sign-in. A working CLI does not prove the desktop route, and a plugin listing does not prove authorization. Do not copy `auth.json` between accounts, daemons or machines. Follow [Codex drift recovery](./MAINTENANCE.md#codex-drift-recovery) for the check and repair order.

## Platform coverage

PowerShell 7 is the shared implementation, so a check that passes on one platform does not prove the side effect landed on another. What is measured and what is not:

| Surface | Measured | Where |
| --- | --- | --- |
| `verify.ps1 -Mode Repo`, `bootstrap.ps1 -DryRun` against the synthetic profile in `test/fixtures/profile` | yes on Windows and Linux; no macOS run on record | CI matrix: windows-latest and ubuntu-latest on every push; the weekly macos-latest leg has not started in any run on record (since 2026-11-03), hosted minutes being refused for the account's spending limit, and it is skipped while `RUNNER_MODE` is self-hosted |
| `.sh` and `.command` syntax | yes on Linux | CI, ubuntu-latest; the macos-latest leg as above |
| `verify.ps1 -Mode Live`, scheduled task, PATH and env writes | yes, Windows only | the capture machine |
| POSIX side effects of a real restore: rc-file PATH append, env values reaching a new shell, `.command` double-click and its elevation prompt | no | a dry run never executes a step body, and no macOS or Linux machine has run one |

Treat every unmeasured row as unverified until a run on that platform says otherwise.

## Failure gates

### Working directories on Windows

Use a persistent per-user directory outside the OS temporary tree for an installed worktree that must survive cleanup or serve a later operation. Before trusting an existing installation, resolve and run the required tool in that tree; a surviving directory or launcher alone cannot establish that its package files remain. When retiring a worktree, check the repository registration and the exact directory separately. If Git released the registration but files remain, record their path and inspect them for untracked work or open handles before disposal. Leave system cleanup settings to the machine owner.

### Maintenance and source links

The repository kit, desktop launcher links, omo shim repair and Codex hook diagnostics are in [Maintenance and source links](./MAINTENANCE.md). Global npm, bun and CPA maintenance is in [Package maintenance](./UPDATES.md#package-maintenance).

### Updates, lifecycle replay and skill links

[Updates and skill links](./UPDATES.md#lifecycle-replay-and-skill-links) covers replaying a failed update or rebuild, checking the executable and its consumers, and linking skill sources locally and on runners.

### Language servers

[Language servers](./LANGUAGE-SERVERS.md) owns the shared client configuration, MCP recovery, the omo LSP daemon and live diagnostic checks.

## Runtime boundary preflight

The order to follow before downloading review tools, copying credentials or dispatching a review, the Windows-hosted provider from WSL and complete review evidence are in [`RUNTIME-PREFLIGHT.md`](./RUNTIME-PREFLIGHT.md).
