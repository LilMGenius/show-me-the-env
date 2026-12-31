# Host backups

Version folders a host makes for itself while it swaps in a new version, which no session runs from and hook repair leaves alone. Which roots are restored, and from what, is [plugin cache recovery](./plugin-cache-recovery.md) (CASE-35, CASE-36, CASE-40).

## CASE-45: hook repair kept bringing back a host's temporary backup folders

- **Symptom**: a cleanup of old plugin versions on 2026-12-10 (KST) left them on disk: the watcher restored about 187 `chrome/latest.backup-<ms>` folders and about 30 earlier agenv versions (`root-watch.log`: `restored removed root`), and Codex then listed its skills from `chrome/latest.backup-1796837804176`, the highest name in plain string order.
- **Root cause**: something on the host (not yet identified) renames a version to `<version>.backup-<ms>` while it swaps in a new one, then deletes it. Each scan recorded every installed version directory, the backups included, and kept a record while any host process older than the removal was alive, or any host process at all for a root ranked above the install (CASE-36). On a machine where Codex is always open, that is forever.
- **Fix**: `src/hooks/plugin-cache.mjs` reads a name ending in `.backup-<digits>` as a host backup: never an installed version, never recorded, never restored. A record an earlier release wrote for one is dropped with its retained bundle, and a copy or an empty folder agenv left at such a name is removed as `backup root`. A backup the host still holds is left for the host to delete.
- **Regression gate**: one CASE-45 test in `test/hooks/cases/watched-roots.mjs`. On the code before this case it fails: once `latest` is renamed to its backup, the scan refills `latest` from that backup.
- **Limit**: the 2026-12-10 cleanup also brought back earlier agenv versions whose records a long-running Codex process keeps alive (CASE-36), which this case does not change. A session that loaded a restored backup copy loses it.
