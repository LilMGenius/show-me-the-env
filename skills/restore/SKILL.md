---
name: restore
description: "Restore selected files and coding-agent session history from a verified SMTE offline bundle into the destination account's original layout."
---

# Restore

Follow [offline transfer](../../references/offline-transfer.md) to verify, restore and retire a regular file bundle. Resolve the destination user's actual folders before reviewing the plan and keep conflicting live files available for comparison. Record the verified destination paths. For restoring an environment profile, use the load skill.

Keep [project dependencies](../../references/offline-transfer.md#project-dependencies) out of manual comparisons and supplemental copies too. Exclude `node_modules` at every depth before scanning or hashing. Restore sources, manifests and lockfiles, then list the project's install command separately in the plan. Treat excluded dependencies as a reinstall step, never as missing backup files.

For a session bundle, use the same `machine transfer verify` and `machine transfer restore` commands with an isolated destination root first. Resolve the destination client's actual store before applying to a live profile. Codex uses the configured `CODEX_HOME` or defaults to `~/.codex`. Match active and archived rollouts, state metadata, history rows and workspace paths by thread ID. Verify an import or merge in isolation first, with known IDs and an existing destination thread as controls. For Codex, run the destination version’s app server against a separate Codex home first and use `thread/list` and `thread/read` with turns enabled. Check the release’s protocol before launching it. Use a supported client import if present. Otherwise require a tested version-compatible merge before touching live state or history databases, and close clients that write those stores for any live overwrite. Use the session move procedure for workspace paths that changed. Keep archive links and client paths distinct.

Reconcile the full indexed ID set with the destination client before completing a session restore. Check normal and archived lists, traverse pagination, and use the installed protocol schema to check source-kind, workspace and account filters. Preserve the stored source kind and explain any filter that hides records. Open old, recent and existing destination samples, including compressed rollouts and paginated history. Record failures by format and exact path.
