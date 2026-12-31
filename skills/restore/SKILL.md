---
name: restore
description: "Bring whole folders back from an old or external drive with every file compared on Windows, or restore selected files and coding-agent session history from a verified SMTE offline bundle into the destination account's original layout."
---

# Restore

For whole folders on an old or external drive attached to this Windows PC, use the [bulk copy or move](../../references/offline-transfer.md#copy-or-move-whole-folders-on-windows). Preview `agenv machine transfer copy <destination> --root <folder>`, check the newer files it would replace, then repeat the command with the printed `--approve` value. Each folder lands below the destination under its own name, so name the parent of the place it belongs. Report every file an `incomplete` result names.

For a bundle, start with the [offline restore preview](../../references/offline-transfer.md#verify-and-recover) on the receiving computer. Resolve the destination user's actual folders before reviewing the plan. Use the preview's missing byte count to decide what still needs copying, and keep conflicting live files available for comparison. Record the verified destination paths and use [retirement](../../references/offline-transfer.md#remove-verified-duplicate-payloads) for duplicate payload. For restoring an environment profile, use the load skill.

Every route leaves out [what can be had again](../../references/offline-transfer.md#what-can-be-had-again). Report reinstall work separately from missing backup files.

For a session bundle, use the same `machine transfer verify` and `machine transfer restore` commands with an isolated destination root first. Resolve the destination client's actual store before applying to a live profile. Codex uses the configured `CODEX_HOME` or defaults to `~/.codex`. Match active and archived rollouts, state metadata, history rows and workspace paths by thread ID. Verify an import or merge in isolation first, with known IDs and an existing destination thread as controls. For Codex, run the destination version’s app server against a separate Codex home first and use `thread/list` and `thread/read` with turns enabled. Check the release’s protocol before launching it. Use a supported client import if present. Otherwise require a tested version-compatible merge before touching live state or history databases, and close clients that write those stores for any live overwrite. Use the session move procedure for workspace paths that changed. Keep archive links and client paths distinct.

Reconcile the full indexed ID set with the destination client before completing a session restore. Check normal and archived lists, traverse pagination, and use the installed protocol schema to check source-kind, workspace and account filters. Preserve the stored source kind and explain any filter that hides records. Open old, recent and existing destination samples, including compressed rollouts and paginated history. Record failures by format and exact path.
