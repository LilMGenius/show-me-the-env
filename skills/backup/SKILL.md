---
name: backup
description: "Copy or move whole folders to another drive with every file compared on Windows, or build and verify an offline SMTE bundle of selected files and coding-agent session history, for a machine move or reinstall."
---

# Backup

When both drives are attached to one Windows PC, use the [bulk copy or move](../../references/offline-transfer.md#copy-or-move-whole-folders-on-windows). Preview `agenv machine transfer copy <destination> --root <folder>` for each folder that matters, or `move` when the source should be emptied. Go through the newer files it would replace, the folders left out and the entries not read with the person, then repeat the command with the printed `--approve` value. An `incomplete` result is not a backup yet. Report each file it names, and run it again once that file can be read. When the command says rclone is missing, [install it](../../references/offline-transfer.md#install-rclone) and preview again.

For a bundle that travels or holds only selected personal files, start with [route selection and the pack plan](../../references/offline-transfer.md#choose-the-route-before-copying) for the selected home-relative roots. Ask for a physical handoff when the plan shows it is the faster available route and only the user can make it. Inventory requested data outside the home separately. For capturing settings into an environment profile, use the save skill.

Both routes leave out [what can be had again](../../references/offline-transfer.md#what-can-be-had-again) and report it by reason. Pack the selected files and give the receiver the inventory digest, exclusion counts by reason and any unresolved paths. Keep required Git history separate from ordinary file payloads.

For session history, inventory the agent stores by their configured paths and native formats. For Codex this covers active and archived JSONL and Zstandard rollouts, plus consistent SQLite backups of state and history. For Claude Code inventory project transcripts, child transcripts, and any legacy store found. For other agents use their store reader. Verify known IDs by [finding a session by its ID](../../references/offline-transfer.md#find-a-session-by-its-id). Keep session payloads and database snapshots private and record their format, counts and dates. Run `agenv machine transfer pack-sessions <separate-bundle> --root codex --root claude` with only the stores requested. It selects supported history files and uses a SQLite backup for versioned Codex state and history databases. Verify this bundle with the same `machine transfer verify` command. Codex SQLite snapshots require Node 22.16 or later. For custom store locations and other agents, follow their reader or export procedure and record the resolved roots separately.

Use `paperthin:ssotize-local` for any subsequent source link conversion. A verified backup receipt, a file identity receipt and a client resume receipt each establish a different outcome.
