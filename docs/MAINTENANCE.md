# Maintenance and source links

Operational maintenance for an installed checkout, linked from the [product contract](./CONTRACT.md#maintenance-and-source-links). For global npm, bun and CPA updates, see [Package maintenance](./UPDATES.md#package-maintenance).

## Repository kit

The repository kit (the CLAUDE link, ignore and line-ending rules, the commit hook, range checker and CI workflow) is the `repokit` skill; this repository carries its installed copies in `hooks/` and `.github/workflows/commits.yml`.

### Markdown budget

From the checkout root, stage new Markdown files and run `node scripts/markdown-budget.mjs .` to check every tracked Markdown file. Keep reference pages and skills under 20,000 UTF-8 bytes and 500 lines. Instructions must stay under 200 lines; root instructions can use up to 20,000 bytes. When a file overflows, move a self-contained section to its owner and leave a link. This repository starts with no legacy allowances or exceptions.

The [Markdown budget workflow](../.github/workflows/markdown-budget.yml) uses the same repokit checker on pushes and pull requests while it is enabled, and [the workflow table](../AGENTS.md#workflows) says whether it is. It supplies the previous push tip or the PR base SHA; if a replaced base is no longer available, the checker reports the fallback to HEAD and its parent. To replay the workflow locally, pass the same SHA after the checkout path (`node scripts/markdown-budget.mjs . <base-commit-sha>`).

## Desktop launchers

`$init` runs environment setup and reconciliation from an identified show-me-the-env checkout. `agenv load` plans and installs the Desktop entrypoints from the agenv copy that runs it; from a checkout, install them with `scripts/copy-desktop-launchers.ps1 -Shortcut`, previewing with `-DryRun`. Windows gets a hardlink to each checkout launcher, replacing a shortcut that targets it or a copy matching a committed version, and refusing any other differing file; a checkout that rewrites a launcher severs the link, and the next run relinks it. A hardlinked `.cmd` sees the Desktop as `%~dp0`, so a launcher that needs the checkout falls back to its default homes. POSIX uses executable shell wrappers that keep the original launcher's relative script paths. Reinstall after moving the checkout. Windows resolves the OS Desktop known folder, including redirected Desktops. Installation does not execute the launchers. Windows hardlink identity was checked on the capture machine; POSIX wrapper execution remains unverified.

`agenv load` puts platform entries from the product's `desktopLaunchers` catalog on the Desktop. An entry with a `tool` applies only when the profile selects that tool. The Desktop is the account's known folder on Windows (`<home>\Desktop` for a run on another home), the `user-dirs.dirs` folder on Linux, or `~/Desktop` on macOS. Load creates no Desktop if the folder is missing. Windows gets a hardlink to the launcher file of the agenv that runs the load, macOS and Linux an executable copy. An entry already in place, or a `copy-desktop-launchers.ps1 -Shortcut` wrapper running it, plans nothing. A shortcut to the launcher, another wrapper, or a file holding its current bytes, a version this machine's agenv installed (a journal receipt) or one the checkout committed is replaced; any other file is a blocked conflict naming it. Each change is an owned write, a Desktop file changed after the plan is a conflict, and no launcher is run.

The npm release adds Windows launcher SHA-256 values from tagged versions to its packaged manifest. A global npm update relinks an existing profile-independent Windows launcher when its bytes match the installed release or an earlier tagged release for that path. It also checks the existing file's hardlink identity: the Desktop entry must stand alone or link back to npm's retired copy of the same launcher. Load still owns first placement, tool-selected launchers and the local journal.

`agenv-update-all.cmd` follows its hardlink to the product copy that ran the last `agenv load`, including a checkout or a global npm install. When npm replaces the source file and the Desktop entry loses its link, the entry runs the current launcher's update flow from the global npm installation. If neither route resolves, it prints the relink instructions. `agenv load` relinks a Desktop entry whose bytes match a launcher it installed.

## Omo shims

Alongside `-Scope Npm` and `-Scope CliProxyApi`, `-Scope OmoShims` (included in `All`) audits installer-marked shims; `-Mode Apply` repairs quote comparisons, relinks missing targets to the same relative path in the newest installed omo cache version, or removes retired shims, without rewriting correct files. Every omo release deletes the cache directory those shims name, so `scripts/repair-omo-shim-task.ps1` registers the hidden `agenv-omo-shims` task (the product manifest's `tasks.omoShims`), which runs the same repair at logon and at minute 0 of every hour from an installed copy of `omo-shims.ps1` and logs to `~/.local/share/show-me-the-env/omo-shims.log`; `agenv load` runs that script on Windows when the profile pins `lazycodex` (the `omoShims.task` list, whose preview calls only its `-Check`), and `verify.ps1 -Mode Live -HostChecks` fails while the task is missing or its runner differs from the checkout.

## Codex drift recovery

1. **ChatGPT desktop native host.** When the CLI still works but the desktop integration stops after an update, check the native host registration used by the affected client and browser profile. Resolve the registered executable and verify that it exists and belongs to the installed release. Repair or reinstall the integration through the current client if the registration is stale; do not copy a registration from another machine. Open a fresh desktop session and verify the affected integration there, not just in the CLI.
2. **MCP OAuth.** Pin `mcp_oauth_callback_port` in the owning Codex profile when the OAuth client requires a fixed redirect. The registered loopback redirect must agree with the listener; check for another process on that port before starting consent. Maintain one distinctly named MCP entry per intended Slack workspace, then authorize and test each entry against its own workspace with a read-only call. An entry in `config.toml` or an installed plugin alone proves neither consent nor workspace identity. Keep grants out of snapshots.
3. **Marketplace and plugin cache.** Pin each Git marketplace to a ref, or list it with a reason in the profile's `codexPlugins.followBranch`; snapshot verification checks this distinction. To refresh a following marketplace on purpose, run `codex plugin marketplace upgrade <marketplace>` and `codex plugin add <plugin>@<marketplace>`; for a pinned marketplace, review and change the pin first. If omo has an independent automatic updater, disable it for a pinned install and verify that a new session still uses the selected ref. If a local `codexx` launcher keeps resolving an old cache, diagnose with the directly resolved `codex` executable under the same profile, permissions and sandbox. Verify the resolved plugin version and hook approvals in a fresh session; do not delete a cache still in use.
4. **App-server daemon.** Bind the daemon to its intended OS account, Codex home and signed-in account. Compare the actual launcher identity and environment with the intended profile, then check `codex login status` under that identity. That status alone does not identify the account: verify it in the signed-in client and test an affected operation through the daemon. On drift, have the authorized operator sign in again under that identity and restart in a maintenance window; never repair it by moving `auth.json` from another profile or machine.

## Host checks

What `verify.ps1 -Mode Live -HostChecks` requires of a machine beyond the profile, linked from [verification](./CONTRACT.md#verification).

`verify.ps1 -Mode Live -HostChecks` checks every omo installer-marked command shim in `CODEX_LOCAL_BIN_DIR` (default `~/.local/bin`) for broken quote comparisons and missing or unparseable targets, including the runtime wrapper and retired component names; on Windows it also runs `ulw-loop.cmd help` (falling back to `omo-agent-toolkit.cmd help`) with NUL stdin and a 20-second timeout.

When the profile selects opencodex, `verify.ps1 -Mode Live -HostChecks` checks the path that brings Codex's route back after a restart where opencodex cannot: a root `openai_base_url` naming the opencodex port must carry opencodex's ownership marker directly above it, since opencodex reads an unmarked route as a foreign gateway, reports it at risk and never re-adopts it; and on Windows, when the desktop app owns the runtime, its Run entry must name an existing executable and stay enabled in StartupApproved, a registration opencodex never verifies there. `maintain.ps1 -Scope OpenCodex -Mode Apply` restores a missing marker and leaves the login entry to the desktop app's own setting (`scripts/opencodex-startup.ps1`).

A machine that runs agent sessions unattended must not be restarted by Windows Update while someone is signed in, since that restart ends every session it hosts. On Windows, `verify.ps1 -Mode Live -HostChecks` fails unless the Windows Update policy key `HKLM\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU` holds `AUOptions` 4 and `NoAutoRebootWithLoggedOnUsers` 1 with `NoAutoUpdate` not 1, the combination Microsoft documents for [preventing automatic restarts while a user is signed in](https://learn.microsoft.com/en-us/windows/deployment/update/waas-restart): updates still download and install, and the restart waits for the person, who also gets a non-failing line while a reboot is pending. `scripts/restart-guard.ps1` reads and judges the state and `scripts/restart-guard.test.ps1` plants every unguarded state against it. Deleting that `AU` key, elevated, undoes the guard.

An unattended host also needs restart protection outside Windows Update: check the app store's update/relaunch behavior, power and sleep policy (including on battery), and vendor updaters or scheduled maintenance. Keep security updates enabled; schedule disruptive work for a window with no active sessions, and verify that the declared services and clients recover after an approved restart. Live verification of the Windows Update key does not certify these other controls.

## Retired quota guard task

The Claude quota guard is no longer a product task: its script, its scheduled task and its alerts moved to the machinekit skill, which registers `machinekit-quota-guard` with its own repair script. `scripts/retire-quota-guard-task.ps1` removes the `agenv-quota-guard` task and the guard copy this product installed (`tasks.retiredQuotaGuard` names both); run it by hand on a machine that still has that task (agenv load does not yet), and `verify.ps1 -Mode Live -HostChecks` fails while that task or copy remains. It leaves the guard's state folder, its log and `launchers/cli-proxy-api-quota.cmd`, which the new task reads.

## Screen log

`agenv ui` writes one JSON line per request to `logs/ui/ui-<YYYY-MM-DD>.jsonl` under the state root (`--state-root`, else `AGENV_STATE_ROOT`, else `show-me-the-env` in `%LOCALAPPDATA%` or `$XDG_STATE_HOME`), by the day in the profile's `snapshotTags.timeZone`. This [DuckDB](https://duckdb.org) query gives each route its requests, statuses, median and 95th-percentile latency, and the causes of its errors and refusals. Put `ui-*.jsonl` in place of one day to read them all.

```sql
select method || ' ' || route as route, count(*) as requests, histogram(status) as statuses,
  quantile_disc(durationMs, 0.5) as p50Ms, quantile_disc(durationMs, 0.95) as p95Ms,
  histogram(error) filter (outcome = 'error') as errors, histogram(error) filter (outcome = 'refused') as refusals
from read_json('<state root>/logs/ui/ui-<YYYY-MM-DD>.jsonl', format = 'newline_delimited', ignore_errors = true,
  columns = {method: 'VARCHAR', route: 'VARCHAR', status: 'INTEGER', durationMs: 'DOUBLE', outcome: 'VARCHAR', error: 'VARCHAR'})
where route is not null group by all order by requests desc;
```

## Memory pressure during shared work

Before scheduling hourly maintenance, compare the same long-lived process across two samples: executable version, PID, start time, private bytes, working set and connections, alongside host available memory. Record the runner VM's startup requirement separately. Trimming working sets can temporarily free RAM for a runner, but does not release private allocations. An increase over one interval alone does not establish a leak.

On Windows an existing on-demand elevated trim task can already empty system working sets. Its exit code does not measure subsequent hard faults or the time a running browser test spends paging its data back in. A persistent orphan watcher already monitors CPU. Launching another watcher on every clock mark would duplicate it. Before unattended trimming, calibrate a low-memory trigger against measured runner failures, test recovery under representative traffic, and establish an exclusion shared by active timed tests and their coordinator. Until those conditions are measurable, keep trimming operator-triggered. Do not restart an active proxy or session host to recover memory without its operator.

A future hourly check should run once at the top of the Seoul hour so the operator can detect missed intervals independently of any agent session. Append one receipt per invocation with its time, available memory before and after, action or skip reason. Live verification must detect a missing receipt after an expected invocation, following [scheduled operation verification](./CONTRACT.md#scheduled-operation-verification).

## GitHub credential cutover

Sign in separately on the destination. Check `git ls-remote --exit-code origin refs/heads/main` against a private repository and read its latest checks with `gh run list`. Run each probe from the account and logon context that will actually use the credential, including scheduled tasks. Keep the source machine signed in until the destination can perform both reads. Git Credential Manager and GitHub CLI can use separate credentials.

Before clearing a stale GitHub CLI registration, check the installed `gh auth logout --help` for `--local`. Ordinary logout can revoke the OAuth token on GitHub and disconnect any device using that token. Use `--local` when the intended change is limited to this installation. [GitHub CLI logout reference](https://cli.github.com/manual/gh_auth_logout)

## Codex hook timeouts

For a burst of Windows Codex hook timeouts, run `node scripts/measure-codex-hook-bundle.mjs <installed-plugin-root> [...]` against the concrete cache version from the session. It reads each bundle once, reports elapsed time, bytes and the bundle-v1 digest, and warms the operating system file cache. Compare the digest to the registered hook content hash and measure the command separately. Codex includes content verification in the hook deadline. The measurement is diagnostic and does not write an approval or change a plugin.
