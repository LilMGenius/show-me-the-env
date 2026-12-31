# Maintenance and source links

Operational maintenance for an installed checkout, linked from the [product contract](./CONTRACT.md#maintenance-and-source-links). For global npm, bun and CPA updates, see [Package maintenance](./UPDATES.md#package-maintenance).

## Repository kit

The repository kit (the CLAUDE link, ignore and line-ending rules, the commit hook, range checker and CI workflow) is the `repokit` skill; this repository carries its installed copies in `hooks/` and `.github/workflows/commits.yml`.

### Markdown budget

From the checkout root, stage new Markdown files and run `node scripts/markdown-budget.mjs .` to check every tracked Markdown file. Keep reference pages and skills under 20,000 UTF-8 bytes and 500 lines. Instructions must stay under 200 lines; root instructions can use up to 20,000 bytes. When a file overflows, move a self-contained section to its owner and leave a link. This repository starts with no legacy allowances or exceptions.

The [Markdown budget workflow](../.github/workflows/markdown-budget.yml) uses the same repokit checker on pushes and pull requests while it is enabled, and [the workflow table](../AGENTS.md#workflows) says whether it is. It supplies the previous push tip or the PR base SHA; if a replaced base is no longer available, the checker reports the fallback to HEAD and its parent. To replay the workflow locally, pass the same SHA after the checkout path (`node scripts/markdown-budget.mjs . <base-commit-sha>`).

## Desktop launchers

`$init` runs environment setup and reconciliation from an identified show-me-the-env checkout. `agenv load` plans and installs the Desktop entrypoints from the agenv copy that runs it (docs/CONTRACT.md); from a checkout, install them with `scripts/copy-desktop-launchers.ps1 -Shortcut`, previewing with `-DryRun`. Windows gets a hardlink to each checkout launcher, replacing a shortcut that targets it or a copy matching a committed version, and refusing any other differing file; a checkout that rewrites a launcher severs the link, and the next run relinks it. A hardlinked `.cmd` sees the Desktop as `%~dp0`, so a launcher that needs the checkout falls back to its default homes. POSIX uses executable shell wrappers that keep the original launcher's relative script paths. Reinstall after moving the checkout. Windows resolves the OS Desktop known folder, including redirected Desktops. Installation does not execute the launchers. Windows hardlink identity was checked on the capture machine; POSIX wrapper execution remains unverified.

## Omo shims

Alongside `-Scope Npm` and `-Scope CliProxyApi`, `-Scope OmoShims` (included in `All`) audits installer-marked shims; `-Mode Apply` repairs quote comparisons, relinks missing targets to the same relative path in the newest installed omo cache version, or removes retired shims, without rewriting correct files. Every omo release deletes the cache directory those shims name, so `scripts/repair-omo-shim-task.ps1` registers the hidden `agenv-omo-shims` task (the product manifest's `tasks.omoShims`), which runs the same repair at logon and at minute 0 of every hour from an installed copy of `omo-shims.ps1` and logs to `~/.local/share/show-me-the-env/omo-shims.log`; `agenv load` runs that script on Windows when the profile pins `lazycodex` (the `omoShims.task` list, whose preview calls only its `-Check`), and `verify.ps1 -Mode Live -HostChecks` fails while the task is missing or its runner differs from the checkout.

## Codex drift recovery

1. **ChatGPT desktop native host.** When the CLI still works but the desktop integration stops after an update, check the native host registration used by the affected client and browser profile. Resolve the registered executable and verify that it exists and belongs to the installed release. Repair or reinstall the integration through the current client if the registration is stale; do not copy a registration from another machine. Open a fresh desktop session and verify the affected integration there, not just in the CLI.
2. **MCP OAuth.** Pin `mcp_oauth_callback_port` in the owning Codex profile when the OAuth client requires a fixed redirect. The registered loopback redirect must agree with the listener; check for another process on that port before starting consent. Maintain one distinctly named MCP entry per intended Slack workspace, then authorize and test each entry against its own workspace with a read-only call. An entry in `config.toml` or an installed plugin alone proves neither consent nor workspace identity. Keep grants out of snapshots.
3. **Marketplace and plugin cache.** Pin each Git marketplace to a ref, or list it with a reason in the profile's `codexPlugins.followBranch`; snapshot verification checks this distinction. To refresh a following marketplace on purpose, run `codex plugin marketplace upgrade <marketplace>` and `codex plugin add <plugin>@<marketplace>`; for a pinned marketplace, review and change the pin first. If omo has an independent automatic updater, disable it for a pinned install and verify that a new session still uses the selected ref. If a local `codexx` launcher keeps resolving an old cache, diagnose with the directly resolved `codex` executable under the same profile, permissions and sandbox. Verify the resolved plugin version and hook approvals in a fresh session; do not delete a cache still in use.
4. **App-server daemon.** Bind the daemon to its intended OS account, Codex home and signed-in account. Compare the actual launcher identity and environment with the intended profile, then check `codex login status` under that identity. That status alone does not identify the account: verify it in the signed-in client and test an affected operation through the daemon. On drift, have the authorized operator sign in again under that identity and restart in a maintenance window; never repair it by moving `auth.json` from another profile or machine.

## GitHub credential cutover

Sign in separately on the destination. Check `git ls-remote --exit-code origin refs/heads/main` against a private repository and read its latest checks with `gh run list`. Run each probe from the account and logon context that will actually use the credential, including scheduled tasks. Keep the source machine signed in until the destination can perform both reads. Git Credential Manager and GitHub CLI can use separate credentials.

Before clearing a stale GitHub CLI registration, check the installed `gh auth logout --help` for `--local`. Ordinary logout can revoke the OAuth token on GitHub and disconnect any device using that token. Use `--local` when the intended change is limited to this installation. [GitHub CLI logout reference](https://cli.github.com/manual/gh_auth_logout)

## Codex hook timeouts

For a burst of Windows Codex hook timeouts, run `node scripts/measure-codex-hook-bundle.mjs <installed-plugin-root> [...]` against the concrete cache version from the session. It reads each bundle once, reports elapsed time, bytes and the bundle-v1 digest, and warms the operating system file cache. Compare the digest to the registered hook content hash and measure the command separately. Codex includes content verification in the hook deadline. The measurement is diagnostic and does not write an approval or change a plugin.
