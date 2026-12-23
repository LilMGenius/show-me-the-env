---
name: update
description: "Audit or update installed tools, package managers, global packages, plugins, and skills through agenv maintenance. Use when someone asks to upgrade their existing setup or to run the npmupg workflow."
---

# Update

1. Resolve the engine through [Find the engine](https://github.com/LilMGenius/show-me-the-env/blob/main/references/install.md#find-the-engine). Use the profile directory the person names or the one in `AGENV_DATA_ROOT`.
2. Run `agenv update --data-root <dir>` to audit. Add `--scope <name>` to limit maintenance. Use `--scope PackageManagers` for the npmupg workflow. The [maintenance contract](https://github.com/LilMGenius/show-me-the-env/blob/main/docs/UPDATES.md) lists the available scopes and the decisions they own.
3. When the person requests execution, run the same command with `--apply`. Pass `--stop-holders` only if the person agreed to end live holder processes. Use the actual exit status and report each failed scope with its reason.
4. Run `agenv save --data-root <dir>` if the person wants to preview recording the resulting versions. Use `agenv load` for tools or packages missing from the machine.
