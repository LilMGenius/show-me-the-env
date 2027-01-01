# show-me-the-env agent contract

Use the owner table before changing a procedure or claim. This repository owns the portable profile schema, tool pins and versioned restore tooling; personal profiles and deployment images belong to their consumers.

| Fact | Owner |
| --- | --- |
| What the product is and the first steps for a new user | [`README.md`](./README.md) |
| How an outside change arrives: fork, setup, adding an adapter, evidence, check times, signing, landing | [`CONTRIBUTING.md`](./CONTRIBUTING.md) |
| How a security problem is reported, and which private route GitHub offers here | [`SECURITY.md`](./SECURITY.md) |
| Install route prerequisites, native artifacts and source setup | [`references/install.md`](./references/install.md) |
| Plain-text entry points for web chat | [`tools/llms-doc.mjs`](./tools/llms-doc.mjs) generates `llms.txt` and `llms-full.txt` |
| Product values: command, data-root variable, `agenv-` task identities, launchers, snapshot defaults, the profile layout a profile may carry | [`manifest.json`](./manifest.json) |
| How a request runs, the rules every command, list, file route and platform keeps with the test that holds each, and why the language, the window and the outside programs were chosen. Read it before adding any of them | [`references/architecture.md`](./references/architecture.md) |
| Which files the package may carry | [`packaging/allowlist.json`](./packaging/allowlist.json), enforced by `scripts/package-check.mjs` |
| Restore, snapshot and verification procedure, failure gates, platform coverage | [`docs/CONTRACT.md`](./docs/CONTRACT.md) |
| What a load reports of the machine: the `check` parts, the second reading after an apply and its exit code | [`docs/LOAD-RESULT.md`](./docs/LOAD-RESULT.md) |
| What `agenv save` captures and refuses, held records, keys and secrets | [`docs/SNAPSHOT.md`](./docs/SNAPSHOT.md) |
| Sign-ins and browsers after `agenv load --recover-login` | [`docs/SIGN-IN.md`](./docs/SIGN-IN.md) |
| The `keepRunning` list: the tasks load registers, what save adds, the live check | [`docs/KEEP-RUNNING.md`](./docs/KEEP-RUNNING.md) |
| Which lists save fills and which a person writes, `agenv lists` and how each package list spells its items | [`docs/LISTS.md`](./docs/LISTS.md) |
| The `windowsSettings` list: each setting, its administrator prompt, restarts and what a machine cannot take | [`docs/WINDOWS-SETTINGS.md`](./docs/WINDOWS-SETTINGS.md) |
| Windows personal-folder locations, old paths and junction rules | [`docs/WINDOWS-SETTINGS.md`](./docs/WINDOWS-SETTINGS.md#personal-folders) |
| Profile tags: the push workflow that tags every commit (`templates/tag-commits.yml`), tag names, retention, the `snapshotTags` keys and `agenv tags` | [`docs/TAGS.md`](./docs/TAGS.md) |
| What a scope names for `agenv load --scope`, what it never restores, its skill copies and receipt | [`docs/SCOPES.md`](./docs/SCOPES.md) |
| `agenv load --tool-archive`: the digest a brought file is checked against and its exit 2 cases | [`docs/TOOL-ARCHIVE.md`](./docs/TOOL-ARCHIVE.md) |
| Repository kit, desktop launchers, omo shims, host checks, memory pressure and Codex hook timing | [`docs/MAINTENANCE.md`](./docs/MAINTENANCE.md) |
| Global package and CPA updates, who owns the CLIProxyAPI service, npm lifecycle payload replay | [`docs/UPDATES.md`](./docs/UPDATES.md) |
| Skill links on this machine, the `skillLinks.repositories` list, which host lists a skill from where, where a failed hourly task is read | [`docs/SKILL-LINKS.md`](./docs/SKILL-LINKS.md) |
| How runners get skills and what each run proves | [`docs/RUNNER-SKILLS.md`](./docs/RUNNER-SKILLS.md) |
| Passwords automation needs: `agenv secret`, the window that asks, the store each system locks to the account, sign-in unlocking and the `sealedSecrets` list | [`docs/SECRETS.md`](./docs/SECRETS.md) |
| Language-server configuration, recovery and live diagnostics | [`docs/LANGUAGE-SERVERS.md`](./docs/LANGUAGE-SERVERS.md) |
| Windows hook repair: how it is built, its cases and their tests, the watcher task and what an upgrade retires | [`docs/HOOKS.md`](./docs/HOOKS.md), [`docs/HOOK-CASES.md`](./docs/HOOK-CASES.md), [`docs/hook-cases/`](./docs/hook-cases/) |
| Runtime boundary preflight, Windows-hosted provider from WSL, complete review evidence | [`docs/RUNTIME-PREFLIGHT.md`](./docs/RUNTIME-PREFLIGHT.md) |
| Every program the product knows and its support level | [`support.json`](./support.json), rendered into [`docs/SUPPORT-MATRIX.md`](./docs/SUPPORT-MATRIX.md) |
| Restore levels and planned work | [`docs/ROADMAP.md`](./docs/ROADMAP.md) |
| Who the product serves first, its journeys and when each is done, the rules every action, release and speed claim keeps, profile trust signals, contribution routing, support order and how growth is read | [`docs/PRODUCT.md`](./docs/PRODUCT.md) |
| What the browser screen lacks against the CLI, one row per command and flag | [`docs/UI-GAPS.md`](./docs/UI-GAPS.md) |
| Keeping ignored ledgers, evidence and notes in the profile | [`docs/IGNORED.md`](./docs/IGNORED.md) |
| Attaching another machine, what a runner may hold, `agenv run` and the model routes `agenv run --routes` keeps | [`docs/MACHINES.md`](./docs/MACHINES.md) |
| What the interim personal repository holds against agenv and the founder's profile, row by row | [`docs/INTERIM-PARITY.md`](./docs/INTERIM-PARITY.md) |

## Repository map

Start at the entry point, then follow the implementation, packaging and checks:

- `bin/agenv.mjs` dispatches CLI commands to `src/commands/`. `src/profiles/` owns profile capture, reconciliation, manifest edits, account checks and snapshot publication. Each manifest list is its own module, `src/list-*.mjs`, and `src/profiles/lists.mjs` plans, applies and saves them. `adapters/profile-files.json` owns live path mappings.
- `src/machines/transfer/` owns the offline bundle format, pack and destination reconciliation, and the bulk copy and move on Windows (`bulk.mjs`), which robocopy carries out (`robocopy.mjs`) and rclone proves (`contents.mjs`). `src/commands/transfer.mjs` maps CLI options and results to that engine. The [offline transfer reference](./references/offline-transfer.md) owns the operator contract. `src/rebuildable.mjs` holds the one list of what a machine can download or build again, which the transfer and `src/ignored/` leave out. No other module names such folders for a backup.
- `src/secret/` keeps a value a person typed once in the account's own store and hands it to a program on standard input; `src/commands/secret.mjs` maps the CLI to it. A test of its window runs on the private desktop `test/helpers/hidden-desktop.ps1` makes, never on the screen.
- `adapters/` owns tool discovery and per-tool behavior; `schemas/` validates profile and engine inputs. `ui/` and `desktop/` host the local interface.
- `skills/<skill>/` is the shared skill tree, with `agenv` as its entry. A job that takes judgment over several steps gets a skill, and a job one command settles gets a row in the entry skill that links the document owning it. Write a command in a skill as code, since the check reads code only. Register each skill in the Claude manifest and README table; the Codex manifest discovers the same tree. The marketplace name is `show-me-the-env`; the installed plugin ID is `agenv@show-me-the-env`. Keep it distinct from the npm package name `show-me-the-env` and command `agenv`; the [plugin migration record](./docs/hook-cases/plugin-cache-recovery.md#case-38-the-plugin-moved-to-another-name-and-sessions-opened-under-the-earlier-one-lost-their-hooks) explains why. `src/hooks/` with `hook-dispatch/` owns Windows hook repair, and no folder, plugin, command or task carries another name for it. `src/hooks/window-guard.mjs` refuses a shell command an agent types that would open a console window (a WMI `Create` without `ShowWindow` 0, a `Start-Process` without `-WindowStyle Hidden`, a node one-liner that detaches a child without `windowsHide`), since repository checks never see a command typed by hand; Claude runs it as this plugin's PreToolUse hook, and Codex as a user hook in `~/.codex/hooks.json` that heal writes pointing at a copy under `~/.local/share/show-me-the-env/window-guard/` (`src/hooks/window-guard-install.mjs`), since Codex voids a plugin hook's approval with every release and keeps a user hook's for as long as its declaration is unchanged.
- `packaging/` owns the distributable payload, `tools/release/` its versioning and publication, `test/` the engine tests and QA cases, and `lab/` fresh-machine verification.
- The product checkout is not a profile. Use `--data-root <profile-dir>` for the CLI, `-DataRoot <profile-dir>` for PowerShell, or `AGENV_DATA_ROOT`. PowerShell profile scripts require a named root; the CLI `save` can instead use the default snapshot repo described in the [contract](./docs/CONTRACT.md#snapshot-boundary). CI dry-runs against the synthetic profile in `test/fixtures/profile`, whose values are all invented.

## Checks and failure rules

| Run from the checkout | What it protects |
| --- | --- |
| `npm ci --ignore-scripts` | Installs the lockfile's dependencies before running checks. Use Node 22 or newer. |
| `pwsh -NoProfile -File ./scripts/verify.ps1 -Mode Repo` | Product layout, package boundary, openness, support data and regression suites; also what the `verify` workflow runs. The [contract](./docs/CONTRACT.md#verification) distinguishes this from live verification. |
| `pwsh -NoProfile -File ./scripts/bootstrap.ps1 -DryRun -DataRoot ./test/fixtures/profile` | Checks the bootstrap plan without applying it. |
| `node --test scripts/skill-meta.test.mjs` | Verifies skill names, metadata, host registration and the README index, that every command in the CLI's dispatch table is reached from the entry skill, and that no skill names a command or skill that does not exist. |
| `node tools/llms-doc.mjs --check` | Confirms the web-chat index and full text match the sources. `test/llms-doc.test.mjs` enforces it in Repo verification; regenerate with `--write`. |
| `node scripts/qa.mjs --case release-docs --variant happy --evidence-dir <output>` | Runs README's Quickstart in disposable homes, checks public claims and checks the screenshot against the running UI on the profile in `test/fixtures/readme-profile.json`. Use `--param rc=<candidate folder>` to test a built binary or `--param write-screenshot=1` to retake the image; a retake measures a new wall time, which README and `references/readme-runs.md` must then state. |
| `node scripts/qa.mjs --case journey-<name> --live <guest> --evidence-dir <output>` | Checks the installed release candidate on a clean guest. A passing Repo check or dry run is not live evidence. |
| Run the file `agenv machine bootstrap --out` writes on a clean Windows (Windows Sandbox or a disposable guest), then sign in with the key | A change under `src/machines/bootstrap/`. Its tests read the script and stand in for Windows, so neither shows that a new machine ends up listening. |

### Workflows

Only `release.yml` runs. The maintainer disabled the other workflows by hand, so no push, pull request or schedule starts a check (read on 2026-12-31 with `gh api repos/LilMGenius/show-me-the-env/actions/workflows`), and no status check is required to land. A change is checked only by whoever runs the command beside its workflow. Never enable one as part of another change.

| Workflow | Command that replaces it |
| --- | --- |
| `verify.yml` | `verify.ps1 -Mode Repo` and the `bootstrap.ps1 -DryRun` line above, `pwsh -NoProfile -File ./scripts/verify.ps1 -Mode Repo -CheckTokenization` for home paths, and on macOS and Linux `git ls-files '*.sh' '*.command' \| xargs -r -n1 bash -n` |
| `capability.yml` | `node scripts/check-capability.mjs` |
| `commits.yml` | `node hooks/commit-range.mjs origin/main..HEAD`, and `--pr-head <commit> <number> "<title>"` for a pull request |
| `markdown-budget.yml` | `node scripts/markdown-budget.mjs . "$(git merge-base origin/main HEAD)"` |
| `hooks.yml` | `node test/hooks/run.mjs` on Windows |
| `qa.yml` | `npm run build:ui` with `ui/dist` left unchanged, `node --test "test/**/*.test.mjs"`, and `node scripts/qa.mjs --case <name> --variant happy\|failure --evidence-dir <output>` for each case the change touches |
| `release-candidate.yml` | `node scripts/release-candidate.mjs assemble` with the flags the workflow passes |

## Working rules

- No personal data enters this repository: no `configs/`, no `secrets/`, no home path, account, token or email beyond the package author. Files come over from the personal repository only through `tools/copy-forward.mjs`, which refuses anything outside its allowlist.
- Write for a stranger installing on a different machine. No value specific to one person, household or company's machines (name, handle, mail address, host name, network address, key file name, user name, home or evidence path) appears in code, defaults, tests, fixtures, docs, skills or commit messages. Take values from arguments, discovery or configuration; [`docs/MACHINES.md`](./docs/MACHINES.md) owns their shape. Use invented values in tests, and never link to a private repository by URL or checkout path.
- One module owns each operation. Keep README claims tied to their checks or measurements, and edit `support.json` or its adapter sources instead of the generated support table. `node scripts/support-table.mjs --check` and `node scripts/support-doc.mjs --check` verify the published copies.
- `scripts/openness-check.mjs` is enforced by Repo verification. Counts in `scripts/openness-baseline.json` may only fall; the owner also runs it with `--needles <file>` from their own records, outside any repository. Search history with `paperthin:deid` before pushing a unit.
- Everything the product registers on a machine (scheduled tasks, services, launchers) is named with the `agenv-` prefix.
- A test that starts a process stops it in a `finally` around its own body, not only in an after hook: `node:test` runs after hooks in the order they were added and skips the rest once one throws, so a fixture's folder removal that races the process's writes leaves the process holding the test file open until the run times out.

## Commits and releases

- Commit messages follow `hooks/commit-msg`, which refuses a commit only where `core.hooksPath` is `hooks`, so run `node hooks/commit-range.mjs origin/main..HEAD` before a push. `main` takes signed commits by fast-forward only; the ruleset forbids deletion, force push and unsigned commits. Fix a landed commit with a new commit, not a rewrite of `main`.
- Every version is published to npm as `show-me-the-env`: the `npm` job of `.github/workflows/release.yml` publishes each tagged version npm lacks, oldest first and stopping at the first failure, through npm trusted publishing, with provenance, and nothing is published by hand or with a token. Its version follows main from the first commit (founder ruling 2026-12-03): `tools/release/release.mjs` counts the Conventional Commit types since the last tag (feat raises the minor, fix and perf the patch, a breaking change the minor below 1.0), and `.github/workflows/release.yml` has daedal-ping[bot] write the `chore(release): v<version>` commit, its tag and its GitHub Release while the repository variable `RELEASES_ENABLED` is `true`.
