---
name: restore
description: "Restore selected files and coding-agent session history from a verified SMTE offline bundle into the destination account's original layout."
---

# Restore

Run `agenv machine transfer verify <bundle>`. Preview `agenv machine transfer restore <bundle> --out <mapped-root>`, review the path mapping and conflicts, and use the exact returned approval digest when applying. Verify the applied result again. Map old user-relative paths to the destination account. Inspect conflicting live files independently. File restore refuses conflicts before applying; retain the live files until their content has been reconciled.

When settling a regular file bundle after restore, preview `agenv machine transfer retire <bundle> --out <mapped-root>`. Apply the retirement digest after checking the full destination and closing writers. The command removes verified duplicate payload files, keeps the inventory, and can resume from a fresh preview if interrupted. Follow [offline transfer](../../references/offline-transfer.md) for exclusions and verification.

For a session bundle, use the same `machine transfer verify` and `machine transfer restore` commands with an isolated destination root first. Resolve the destination client's actual store before applying to a live profile. Codex uses the configured `CODEX_HOME` or defaults to `~/.codex`. Match active and archived rollouts, state metadata, history rows and workspace paths by thread ID. Verify an import or merge in isolation first, with known IDs and an existing destination thread as controls. For Codex, run the destination version’s app server against a separate Codex home first and use `thread/list` and `thread/read` with turns enabled. Check the release’s protocol before launching it. Use a supported client import if present. Otherwise require a tested version-compatible merge before touching live state or history databases, and close clients that write those stores for any live overwrite. Use the session move procedure for workspace paths that changed. Keep archive links and client paths distinct.

Reconcile the full indexed ID set with the destination client before completing a session restore. Check normal and archived lists, traverse pagination, and use the installed protocol schema to check source-kind, workspace and account filters. Preserve the stored source kind and explain any filter that hides records. Open old, recent and existing destination samples, including compressed rollouts and paginated history. Record failures by format and exact path. For the environment profile, use the load skill.
