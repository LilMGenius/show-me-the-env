---
name: backup
description: "Build and verify an offline SMTE bundle containing selected files and, when requested, coding-agent session history for a machine move or reinstall."
---

# Backup

Start with [route selection and the pack plan](../../references/offline-transfer.md#choose-the-route-before-copying) for the selected home-relative roots. Ask for a physical handoff when the plan shows it is the faster available route and only the user can make it. Inventory requested data outside the home separately. For capturing settings into an environment profile, use the save skill.

Follow the [project exclusions](../../references/offline-transfer.md#project-dependencies) for the plan and any manual transfer. Pack the selected files and give the receiver the inventory digest, exclusion counts by reason and any unresolved paths. Keep required Git history separate from ordinary file payloads.

For session history, inventory the agent stores by their configured paths and native formats. For Codex this covers active and archived JSONL and Zstandard rollouts, plus consistent SQLite backups of state and history. For Claude Code inventory project transcripts, child transcripts, and any legacy store found. For other agents use their store reader. Use the session reader documented by `mw:goal2goal` to verify known IDs. Keep session payloads and database snapshots private and record their format, counts and dates. Run `agenv machine transfer pack-sessions <separate-bundle> --root codex --root claude` with only the stores requested. It selects supported history files and uses a SQLite backup for versioned Codex state and history databases. Verify this bundle with the same `machine transfer verify` command. Codex SQLite snapshots require Node 22.16 or later. For custom store locations and other agents, follow their reader or export procedure and record the resolved roots separately.

Use `paperthin:ssotize-local` for any subsequent source link conversion. A verified backup receipt, a file identity receipt and a client resume receipt each establish a different outcome.
