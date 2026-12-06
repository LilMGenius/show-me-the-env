# Maintenance and source links

Operational maintenance for an installed checkout, linked from the [product contract](./CONTRACT.md#maintenance-and-source-links). For global npm, bun and CPA updates, see [Package maintenance](./UPDATES.md#package-maintenance).

## Repository kit

The repository kit (the CLAUDE link, ignore and line-ending rules, the commit hook, range checker and CI workflow) is the `repokit` skill; this repository carries its installed copies in `hooks/` and `.github/workflows/commits.yml`.

## Desktop launchers

`$init` runs environment setup and reconciliation from an identified show-me-the-env checkout. Install Desktop entrypoints with `scripts/copy-desktop-launchers.ps1 -Shortcut`, previewing with `-DryRun`. Windows gets a hardlink to each checkout launcher, replacing a shortcut that targets it or a copy matching a committed version, and refusing any other differing file; a checkout that rewrites a launcher severs the link, and the next run relinks it. A hardlinked `.cmd` sees the Desktop as `%~dp0`, so a launcher that needs the checkout falls back to its default homes. POSIX uses executable shell wrappers that keep the original launcher's relative script paths. Reinstall after moving the checkout. Windows resolves the OS Desktop known folder, including redirected Desktops. Installation does not execute the launchers. Windows hardlink identity was checked on the capture machine; POSIX wrapper execution remains unverified.

## Omo shims

Alongside `-Scope Npm` and `-Scope CliProxyApi`, `-Scope OmoShims` (included in `All`) audits installer-marked shims; `-Mode Apply` repairs quote comparisons, relinks missing targets to the same relative path in the newest installed omo cache version, or removes retired shims, without rewriting correct files. Every omo release deletes the cache directory those shims name, so `scripts/repair-omo-shim-task.ps1` registers the hidden `agenv-omo-shims` task (the product manifest's `tasks.omoShims`), which runs the same repair at logon and at minute 0 of every hour from an installed copy of `omo-shims.ps1` and logs to `~/.local/share/show-me-the-env/omo-shims.log`; bootstrap registers it and `verify.ps1 -Mode Live` fails while it is missing or its runner differs from the checkout.

## Codex hook timeouts

For a burst of Windows Codex hook timeouts, run `node scripts/measure-codex-hook-bundle.mjs <installed-plugin-root> [...]` against the concrete cache version from the session. It reads each bundle once, reports elapsed time, bytes and the bundle-v1 digest, and warms the operating system file cache. Compare the digest to the registered hook content hash and measure the command separately. Codex includes content verification in the hook deadline. The measurement is diagnostic and does not write an approval or change a plugin.
