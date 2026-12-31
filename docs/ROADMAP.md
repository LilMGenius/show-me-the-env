# show-me-the-env roadmap

North star: a new machine becomes this machine's AI coding environment with one command, and `verify.ps1 -Mode Live` proves it. Every row below is judged again about every two weeks, as the global rule frontierTargets sets; a row that no longer holds leaves with its reason in the commit. Who the product serves first and the rules this work keeps are in [the product direction](./PRODUCT.md).

## Restore levels

Driving automation is graded by SAE J3016 from 0 (no automation) to 5 (anywhere, no driver). show-me-the-env uses the same ladder for how much of a machine comes back without a person.

| Level | What comes back | Proof | Position |
| --- | --- | --- | --- |
| 0 | Nothing: a person reinstalls and reconfigures by hand | none | |
| 1 | An inventory: what the machine runs is recorded | [`support.json`](../support.json), manifest lists | |
| 2 | Settings and lists on the same OS, restored by script and compared live | `agenv save` and `agenv load` previews, `verify.ps1 -Mode Live` | ◀ **now, Windows** |
| 3 | One command into an empty home reproduces every file, list and link type the last save recorded | an empty-home restore test in `verify.ps1 -Mode Repo` | ◀ next target |
| 4 | The same on macOS and Linux, measured on real runs | [platform coverage](./CONTRACT.md#platform-coverage) rows marked yes | |
| 5 | Every machine stays in step without being asked: scheduled save, drift found and repaired | a scheduled job and its log | |

## Coverage

Counted from [`support.json`](../support.json) by `node scripts/support-table.mjs`; Detected means installed here with nothing saved yet.

<!-- support-progress:start -->

| ✅ Full | 🟡 Partial | 👀 Detected | 🗓️ Planned | Full among installed |
| --- | --- | --- | --- | --- |
| 17 | 17 | 33 | 118 | 17 of 67 (25%) |

<!-- support-progress:end -->

## Milestones

Each milestone is a set of functional gates, with the distribution it opens once its gates hold. None of them is a version number yet, and none has a date or a target count.

| Milestone | Gates | Distribution | State |
| --- | --- | --- | --- |
| v0.1 | private data boundary, the creator's own profile, one action contract for CLI and window, a measured timing baseline, source links kept | a demo reproducing a measured environment | built and exercised on Windows and Linux; whether it is 0.1 is the founder's review |
| v0.2 | checkout-free install with PATH on clean Windows and macOS, parallel changes, recovery after an interruption | pilots with teammates and AX educators, profile pull requests, cold and warm demos | install and PATH verified on Windows and Linux; macOS unverified; parallel changes measured and kept off by default; recovery tested on fixtures only |
| v0.3 | support matrix per tool, operation and platform, inventory-to-gap contributions, verification per revision | trust signals kept apart from the creator catalog | built; contributions are drafted and sent only on approval |
| v0.5 | a desktop window over the same actions, browse, adopt and contribute, a measured decision on a native rewrite | creators sharing their profiles, an optional marketplace | window built in the browser; rewrite decided against on measurement |
| v1.0 | stable contracts, update and rollback, signed distribution where possible, owned support | applications to the curated channels it qualifies for | not met: no rollback command, no signed distribution |
| Sustained | compatibility kept, a support load the maintainers can carry, adapters from contributors | recipes for schools and teams, releases that stay useful | not started |

## How adoption will be counted

Five counts are kept apart and never added together: profile views, adoption attempts, working installs, repeat use and contributions. A repeated view is not a reach or an install. None is collected yet, and none has a source built into `agenv`; a count that comes from telemetry is taken only with the person's consent.

No repository star target is set. A target number needs a source, so it stays blank until the public growth curve of a comparable frontier repository is found.

## Work

✅ Done · 🔨 In progress · ⏭️ Next · 🗓️ Later

| # | Work | Status | Proof | Lands in |
| --- | --- | --- | --- | --- |
| 1 | Snapshot and restore of Codex, Claude Code, CLIProxyAPI and OpenCodex settings, with home paths tokenized | ✅ Done | `test/save.test.mjs`, `test/load.test.mjs` at 5dc783c915d8 | `adapters/profile-files.json`, `src/profiles/save.mjs`, `src/profiles/load.mjs` |
| 2 | Hidden CLIProxyAPI service task and launchers | ✅ Done | `test/adapters/cli-proxy-api.test.mjs`, `test/cases/cli-proxy-api.mjs`, `test/cpa-launcher.test.mjs` at 5dc783c915d8; clean-guest service receipts at ca5e47a7143a | the service operation in `adapters/cli-proxy-api/adapter.mjs`, `launchers/` |
| 3 | Manifest lists follow the machine both ways: `agenv save` reads npm globals, Claude and Codex plugins, MCP servers, ChatGPT connectors, Chrome, VS Code and gh extensions and every package list from the machine, and `agenv load` adds each missing entry with its owner tool and also restores the user environment, PATH entries, git config, skill packages and skill links; a manifest section neither handles fails `test/lists.test.mjs` unless its exclusion names a reason. Conda environments are read but not created, and derived artifacts are not re-derived | ✅ Done | `test/lists.test.mjs`, `test/package-lists.test.mjs`, `test/windows-path.test.mjs`, `scripts/link-skills.test.mjs` at 5dc783c915d8 | `src/profiles/lists.mjs` |
| 4 | Hourly omo shim repair task, which `agenv load` registers on Windows when the profile pins `lazycodex` | 🔨 In progress | `scripts/omo-shims.test.ps1`, `test/task-guards.test.mjs`; no clean-guest receipt yet | `scripts/repair-omo-shim-task.ps1`, the `omoShims.task` list in `src/profiles/lists.mjs` |
| 5 | Supported-program registry rendered as the README tables, checked against the manifest | ✅ Done | `scripts/support-table.test.mjs` at 5dc783c915d8 | `support.json`, `docs/SUPPORT-MATRIX.md`, `scripts/support-table.mjs` |
| 6 | Deterministic save, load and init: one script per skill, ssotize-local link types recorded and restored, empty-home restore test | 🔨 In progress | | `skills/save`, `skills/load`, `skills/init`, `scripts/` |
| 7 | MCP servers and ChatGPT connectors as manifest lists; connectors are recorded and reconnected by a person | 🔨 In progress | | `manifest.json`, `src/profiles/lists.mjs` |
| 8 | Local model runners (Ollama model list, `OLLAMA_*` variables, LM Studio settings) and CLI tool configs (gh and its extensions, Vercel, AWS, gcloud) | 🔨 In progress | | `support.json`, `manifest.json` |
| 9 | Claude's `~/.claude.json` MCP block, extracted apart from its account and session state | ⏭️ Next | | `src/profiles/save.mjs`, `src/profiles/files.mjs` |
| 10 | One adapter per program: detect, capture, restore and verify together, and `support.json` generated from the adapters | ⏭️ Next | | `adapters/`, `support.json` |
| 11 | Chrome extension list for the working profile, and Aside settings that are not account state | ⏭️ Next | | `manifest.json` |
| 12 | Preferences of the game engines and creative tools installed here: Unity, Unreal Engine, Godot, GameMaker, Visual Studio, Photoshop, Illustrator | ⏭️ Next | | `manifest.json` files |
| 13 | macOS terminals and shells (Ghostty, iTerm2, tmux, cmux, Zsh, Bash, Starship) before the first Mac restore | 🗓️ Later | | `manifest.json` files with a macOS flag |
| 14 | A real macOS and Linux restore, recorded in platform coverage | 🗓️ Later | | `docs/CONTRACT.md` |
| 15 | Planned programs move up once installed with state worth carrying | 🗓️ Later | | `support.json` |
| 16 | Every CLI command and flag operable from the browser screen as well; the [gap list](./UI-GAPS.md) names each one the screen lacks, profile tags and `load --scope` among them | ⏭️ Next | | `ui/src/app.jsx`, `src/ui/server.mjs`, `docs/UI-GAPS.md` |
| 17 | Recheck each supported tool's official install and PATH route and LazyCodex's contribution contract, and compare with ECC and gstack | ⏭️ Next | | `adapters/`, `docs/PRODUCT.md` |
| 18 | Programs such as ima2, BrowserSkill and Tailscale kept running across reboots on Windows, which agenv owns (founder ruling 2026-12-05); ima2's own always-on mode then ran only on macOS and Linux | ✅ Done | `test/keep-running.test.mjs` at 7255d40d94b6 | `src/platform/keep-running.mjs`, `docs/KEEP-RUNNING.md` |
| 19 | Save and restore through one Node CLI: the PowerShell snapshot script is gone, `bootstrap.ps1` only runs `agenv load` and load registers the omo shim task; next, quota guard retirement in load, CLIProxyAPI in its adapter's version folder, and the Live checks in `agenv doctor` | 🔨 In progress | `test/save-cpa-cap.test.mjs`, `test/doctor-path.test.mjs`, `test/task-guards.test.mjs` | [PowerShell scripts that remain](#powershell-scripts-that-remain) |
| 20 | Refactor command and skill entry points across agenv. Map workflows to CLI commands, skills and implementation owners. Define in `AGENTS.md` when a workflow warrants a skill, where its procedure lives, and how CLI help and plugin registration stay aligned. Start with save/load, offline backup/restore and ignored-file archives. | ⏭️ Next | Verify CLI discovery and installed skill routing. Preserve existing commands, approval flows and stored data formats. | `AGENTS.md`, `bin/agenv.mjs`, `src/commands/`, `skills/` |

## PowerShell scripts that remain

`agenv save` is the one capture and `agenv load` the one restore (founder approval 2026-11-25: a tool's version lives in its pin, only save writes the profile, an installer only installs). The PowerShell snapshot script left on 2026-12-12 once save refused the one thing it checked that save did not, a CLIProxyAPI output cap lowered by a payload override (`test/save-cpa-cap.test.mjs`). Each script below stays for the reason in its row and leaves when the Node path does its work; `test/roadmap-scripts.test.mjs` fails a script under `scripts/` without its row.

| Script | Why it stays | Leaves when |
| --- | --- | --- |
| `scripts/bootstrap.ps1` | the entry a checkout's README and `bootstrap.sh` name; it only runs `agenv load` (`-DryRun`, `-Approve`, `-IncludeSecrets`) | a release drops the checkout route and `bootstrap.sh` calls `agenv load` itself |
| `scripts/verify.ps1` | `-Mode Repo` is the CI entry point over the regression suites; `-Mode Live -HostChecks` holds machine checks `agenv doctor` lacks (task contracts, HTTP status, skill drift, Codex app authorization) | each Live check runs in `agenv doctor`, which already reads tool versions on the PATH a new terminal gets |
| `scripts/common.ps1` | the helpers every script here dot-sources (data root, tokens, user environment writes, `Get-CpaOutputCapViolations`) | the last script that dot-sources it leaves |
| `scripts/maintain.ps1` | `agenv-update-all` updates winget, npm, packages, plugins, omo shims, CLIProxyAPI and OpenCodex through it; its CLIProxyAPI scope still rewrites the pin and a versioned `CLI_PROXY_API_HOME` | CLIProxyAPI runs from the adapter's version folder, pointer and fixed shim (a restart with no live proxy connection, on the leader machine) and each update moves into its adapter's update step |
| `scripts/winget-operation.ps1` | maintenance and the Windows PowerShell handoff share exact WinGet operation arguments and the machine-only elevation retry | the Node WinGet manager runs both callers, including the self-update handoff, with the same token and exit reporting |
| `scripts/repair-service.ps1` | `maintain.ps1` re-registers the CLIProxyAPI task through it after a release changes the home folder; an entry the adapter runs is repaired by the adapter | the CLIProxyAPI home stops carrying the version, so nothing is rewritten after an update |
| `scripts/omo-shims.ps1` | the shim audit and repair `maintain.ps1 -Scope OmoShims` and the `agenv-omo-shims` task run | the task runs the lazycodex adapter's repair operation, which already repoints dangling shims in Node |
| `scripts/repair-omo-shim-task.ps1` | registers `agenv-omo-shims`; `agenv load` runs it through the `omoShims.task` list when the profile pins `lazycodex` | the `omoShims.task` list registers the task through schtasks as `src/platform/keep-running.mjs` does |
| `scripts/repair-skill-links-task.ps1` | registers `agenv-skill-links`; `agenv load` runs it through the `skillLinks.tasks` list | the `skillLinks.tasks` list registers the task through schtasks itself |
| `scripts/repair-runner-skills-task.ps1` | registers `agenv-runner-skills`; `agenv load` runs it beside the skill link task | the same move as the skill link task |
| `scripts/repair-ignored-sync-task.ps1` | registers `agenv-ignored-sync` for the profile's `ignoredSync` runners; run by hand | `agenv ignored` registers its own task |
| `scripts/repair-ping-admin-watch-task.ps1` | registers the ping-admin watcher task on a runner; run by hand | the watcher joins the profile's `keepRunning` list |
| `scripts/retire-quota-guard-task.ps1` | removes the old `agenv-quota-guard` task once machinekit's guard runs; `verify.ps1 -Mode Live -HostChecks` fails while it remains | no machine on record still has the old task |
| `scripts/copy-desktop-launchers.ps1` | `agenv-update-all.cmd` and `verify.ps1` call it; `agenv load` places the launchers through `src/desktop-launchers.mjs` | the launcher and verify read `src/desktop-launchers.mjs` |
| `scripts/browser-priority.ps1` | sets below-normal priority for headless browser images, which needs a machine-wide registry write; `verify.ps1` checks it | an adapter owns that machine setting |
| `scripts/codex-app-auth-check.ps1` | `verify.ps1 -Mode Live -HostChecks` reads Codex app authorization with it | `agenv doctor --readiness` reads app authorization |
| `scripts/opencodex-startup.ps1` | `verify.ps1` and `maintain.ps1` check that Codex still reaches OpenCodex after a reboot | the opencodex adapter's verify does the check |
| `scripts/engine-installations.ps1` | Windows engine and launcher locations are observed through the installed-program inventory | the engine adapters report equivalent installation identity and duplicate detection |
| `scripts/provider-login.ps1` | approved Windows provider recovery starts in the interactive desktop and reports the account back to its caller | the application can run and verify the same interactive recovery through its Windows runtime |
| `scripts/restart-guard.ps1` | `verify.ps1` checks the Windows Update restart guard with it | the check moves into `agenv doctor` |

The derived artifacts (`slides-grab install-runtime`), which the old bootstrap re-ran, are re-derived by nobody until `derived` gets a load handler.

## Memory pressure during shared work

Before scheduling hourly maintenance, compare the same long-lived process across two samples: executable version, PID, start time, private bytes, working set and connections, alongside host available memory. Record the runner VM's startup requirement separately. Trimming working sets can temporarily free RAM for a runner, but does not release private allocations. An increase over one interval alone does not establish a leak.

On Windows an existing on-demand elevated trim task can already empty system working sets. Its exit code does not measure subsequent hard faults or the time a running browser test spends paging its data back in. A persistent orphan watcher already monitors CPU. Launching another watcher on every clock mark would duplicate it. Before unattended trimming, calibrate a low-memory trigger against measured runner failures, test recovery under representative traffic, and establish an exclusion shared by active timed tests and their coordinator. Until those conditions are measurable, keep trimming operator-triggered. Do not restart an active proxy or session host to recover memory without its operator.

A future hourly check should run once at the top of the Seoul hour so the operator can detect missed intervals independently of any agent session. Append one receipt per invocation with its time, available memory before and after, action or skip reason. Live verification must detect a missing receipt after an expected invocation, following [scheduled operation verification](./CONTRACT.md#scheduled-operation-verification).
