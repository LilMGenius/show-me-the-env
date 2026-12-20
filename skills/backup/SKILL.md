---
name: backup
description: "Build and verify an offline SMTE bundle containing selected files and, when requested, coding-agent session history for a machine move or reinstall."
---

# Backup

Use the installed SMTE version that lists `machine transfer` in its help. Pack selected home-relative roots into a new folder outside those roots with `agenv machine transfer pack <bundle> --root <folder> ...`. Run `agenv machine transfer verify <bundle>` on the receiving computer. Record each original root and every excluded or unresolved path. Inspect separately chosen data held outside the home, including user data in application directories. The pack command operates on home-relative roots.

For session history, inventory the agent stores by their configured paths and native formats. For Codex this covers active and archived JSONL and Zstandard rollouts, plus consistent SQLite backups of state and history. For Claude Code inventory project transcripts, child transcripts, and any legacy store found. For other agents use their store reader. Use the session reader documented by `mw:goal2goal` to verify known IDs. Keep session payloads and database snapshots private and record their format, counts and dates. Run `agenv machine transfer pack-sessions <separate-bundle> --root codex --root claude` with only the stores requested. It selects supported history files and uses a SQLite backup for versioned Codex state and history databases. Verify this bundle with the same `machine transfer verify` command. Codex SQLite snapshots require Node 22.16 or later. For custom store locations and other agents, follow their reader or export procedure and record the resolved roots separately.

Use `paperthin:ssotize-local` for any subsequent source link conversion. A verified backup receipt, a file identity receipt and a client resume receipt each establish a different outcome.
