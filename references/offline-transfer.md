# Transfer selected folders offline

When both drives are attached to one Windows PC, [copy or move whole folders](#copy-or-move-whole-folders-on-windows) directly. For everything else, pack a bundle. Use a private local disk or removable drive. The transfer is separate from the profile. It does not contact another machine, run a sync job or change what save and load do. Files are stored as plaintext. Choose a disk you control and review the selected folders for sensitive material first.

## Choose the route before copying

```sh
agenv machine transfer plan ./trip --root Photos --root Documents/Letters
```

Run the plan on the smallest required roots before hashing, compressing or sending files. It prunes the same named exclusions as pack, then reports candidate file counts, main-stream bytes, the largest file and space available on the destination volume. It reads directory entries and metadata only. Files can still be excluded later by the contents and stream checks. Compare the result with free space and the drive's file-size limits.

When a network copy is an option, estimate its transfer time from these bytes and measured throughput. Include the time to prepare and verify each route. If a local or removable drive takes less time and someone must connect or carry it, request that action when choosing the route. Give them the selected roots, the exclusions and the destination. Continue with work that does not depend on the copy while they move it. When the drive is already attached, pack directly to it to avoid writing a second full bundle first.

The plan reports when Git metadata is excluded. For a Git checkout you can fetch again, carry only work that the remote and verified destination do not hold. Preserve needed local refs, stash, uncommitted changes and untracked assets separately. A linked worktree's `.git` pointer depends on the parent repository's Git directory. A bulk copy of the worktree folders alone cannot recover that history. Use the parent repository and its worktree registrations to locate what each folder holds before either source is retired.

## Make a copy

```sh
agenv machine transfer pack ./trip --root Photos --root Documents/Letters
agenv machine transfer verify ./trip
```

Each `--root` selects a folder below your home. Use forward slashes. Packing writes immediately to a new folder whose parent already exists. The transfer cannot be inside the selection. Keep the printed inventory SHA-256 separately. Carry the entire folder, including `01-Files` and `02-Reports`.

The inventory counts exclusions by reason. The command skips links, multiply linked files, special files, OneDrive folders, [what can be had again](#what-can-be-had-again), profile and credential paths and files containing recognized secret patterns. This filter cannot identify every secret or a network mount presented as a local disk. Use only local, unsynced paths. Close applications that might edit the files while you copy them.

On Windows, ordinary file transfers use Windows PowerShell to enumerate file streams. They keep the exact bytes of `Zone.Identifier` on a drive that supports named streams. A file with any other named stream or a recognized secret in the zone data is excluded as a whole. Review the exclusion count and keep the originals. The byte count covers the main file contents. The inventory records a separate SHA-256 for the zone data or its explicit absence.

## What can be had again

A backup keeps what cannot be had again. Packing, restoring, the [bulk copy and move](#copy-or-move-whole-folders-on-windows) and [`agenv ignored`](../docs/IGNORED.md) leave out the folders in this table and report each reason with its count. [`src/rebuildable.mjs`](../src/rebuildable.mjs) holds the list they all read.

| Left out | Folders | What proves it |
| --- | --- | --- |
| Installed dependencies | `node_modules`, `bower_components`, `vendor` | The name at any depth. `vendor` needs a `composer.json` beside it |
| Virtual environments | `.venv`, `venv`, `env`, `virtualenv` | The name for `.venv`. The others need `pyvenv.cfg` inside |
| Tool caches | `__pycache__`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.tox`, `.nox`, `.next`, `.nuxt`, `.svelte-kit`, `.turbo`, `.parcel-cache`, `.cache`, any folder with a [cache tag](https://bford.info/cachedir/) | The name at any depth. `.cache` needs a `package.json` beside it, and a tagged folder the signature in its `CACHEDIR.TAG` |
| Build output | `build`, `dist`, `out`, `coverage`, `target`, `bin`, `obj`, `.gradle`, Unity's `Library` and `Temp` | The manifest of the tool that writes that folder, beside it (`package.json`, `Cargo.toml`, `pom.xml`, `build.gradle`, `pyproject.toml`, `setup.py`, a .NET project file or `ProjectSettings`). A CMake folder needs `CMakeCache.txt` inside |
| Package manager downloads | The caches and stores of npm, pnpm, Yarn, Bun, pip, uv, NuGet, Cargo, Go, Gradle and Maven | The folder the tool's own variable or settings file names, or its default below any home folder, including one from an earlier Windows on another drive |

A folder that only looks alike is kept, such as `build` with no manifest beside it. `build` also stays when `package.json` names electron-builder, which reads icons and installer files from there. Other hand-written files in a folder named like build output beside a manifest are left out, so check such folders before you erase the original.

Each folder is skipped before its contents are read. The inventory records one exclusion per folder with its reason and omits its path. An explicit root inside one is rejected. A restore also leaves out such folders when an earlier version packed them. They stay in the bundle.

Source files, package manifests, lockfiles and similarly named files such as `node_modules.md` go along. Plan to reinstall from them on the destination using the project's package manager, for example `npm ci` for a trusted npm project with a matching lockfile. Restore does not run that command.

## Copy or move whole folders on Windows

```sh
agenv machine transfer copy E:/new --root D:/old/Pictures --root D:/old/Projects
agenv machine transfer move E:/new --root D:/old/Pictures
```

Use these when both drives are attached to one Windows PC, for example after a reinstall. Windows' own [robocopy](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/robocopy) copies the files, and [rclone](https://rclone.org/commands/rclone_check/) then reads each file and its copy and compares their contents. Both commands leave out [what can be had again](#what-can-be-had-again). Each chosen folder lands below the destination under its own name. A `--root` without a drive is read from your home. Every other file goes, credentials and Git folders included, so choose a drive you control. [Architecture decisions](architecture.md#bulk-copies-on-windows-robocopy-and-rclone) records why these two were chosen, with the measured times.

The first run is a preview. It writes nothing and reads only folder listings, file times and the manifest beside a build folder. It shows the files to copy, how many go over an older copy, how many are already at the destination, each newer file there that would be replaced, each folder left out with its reason, each entry that is not read, and the free and needed space. Check the list and repeat the command with the printed `--approve` value. The approval covers the chosen folders, the destination, the folders left out and the newer files that would be replaced. A change in one of those needs a new preview. A file that changes in between is copied as it is when the run starts. A preview shows the first 40 entries of a long list and `--json` carries all of them.

agenv counts a file as copied only when rclone reports its contents equal to the copy and robocopy named no error for it. A second run copies and compares only files whose size or time differs.

A move copies in the same way and then compares every source file with its copy, including files an earlier run had copied. Its copies are written past Windows' memory, so the comparison reads the drive. agenv removes a source file only when the comparison matched and the file has not changed since the run started. The folders left out stay at the source.

These files also stay at the source, and the result names each one with its reason.

- An online-only file, whose contents a cloud client has not downloaded. Copying it would make the client fetch it, so no part of the command opens it.
- A link or junction. It is neither followed nor copied.
- A file robocopy could not open or rclone could not confirm, such as one that another program holds.

While one of them is left, the status is `incomplete` and the exit code is 5, even when everything else was copied. When a file failed, the result also names the folder that holds the logs. A copy that was damaged but kept its size and time shows as `its contents differ from the copy`. Delete that copy and preview again.

Alternate file streams travel only between NTFS drives, so a move to an exFAT drive loses them. rclone compares the main contents of a file and leaves its streams out. Access control lists do not travel. After a copy, Windows may answer the comparison from its memory where a move reads the drive.

On macOS and Linux both commands stop and name `rsync`, which does this work there.

### Install rclone

robocopy is part of Windows. agenv looks for `rclone.exe` on PATH and in the folder winget unpacks it to. When rclone is missing, the command stops before reading your folders, since robocopy compares sizes and times only. agenv does not bundle rclone and never copies without the comparison. It hides your own rclone settings from the comparison, because one of them could make rclone compare sizes alone.

Install it with `winget install --id Rclone.Rclone --exact`. A profile brings it to each Windows PC when its `packageLists.wingetPackages` holds `Rclone.Rclone`. [Profile lists](../docs/LISTS.md) explains how `agenv save` fills that list from a PC that has it.

rclone is free under the [MIT licence](https://github.com/rclone/rclone/blob/master/COPYING), at a workplace too.

## Verify and recover

```sh
agenv machine transfer restore ./trip --out ./recovered
```

Run the restore preview on the receiving computer as soon as the bundle is available there. It verifies the same receipt and payload as `verify` and compares the destination in that pass. Use `verify` when checking a bundle without a destination. Compare the reported inventory SHA-256 with the one you kept. A matching checksum alone cannot tell you who created a transfer.

Use Windows to verify and restore files with zone data. A missing, changed or additional file stream prevents a match. The stream checks cover ordinary files only. They do not cover session bundles or directory streams. The transfer does not reproduce access control lists.

For older ordinary transfers (format 1), `verify` checks the main file contents and returns exit 3 with `streamVerification` set to `unverified`. The old inventory cannot establish which streams the originals had. You can still preview and restore the files. On Windows the approval includes any surviving zone data for the files to copy. Keep the old transfer after recovery. Retirement is disabled for it on every platform.

Choose an existing destination outside the transfer folder. The preview writes nothing. It reports the count and byte total for matching and missing files. Exit 3 means files or folders are missing. Review the destination and repeat the restore command with the printed `--approve` value. This approval binds the inventory, destination and missing paths. Matching files stay in place on reruns, including after an interrupted restore. A conflict or changed approval stops the restore with exit 4. Compare the reported conflicting path separately instead of copying the entire tree to a new destination.

On Windows, a regular file bundle restored with `--out` set to the user home maps recorded `Desktop/` paths to the Desktop folder Windows displays, including a redirected OneDrive Desktop. The preview prints that folder and binds it to the approval digest. Retirement uses the same mapping. A staging destination keeps the recorded paths under the selected folder. Packing still reads the explicitly selected local directories and excludes cloud folders.

The command never replaces or removes existing files. If a copy is interrupted, use a new folder for another pack. For a partial restore, run the preview again. If a file conflicts, keep it and choose another destination. Restore copies ordinary file contents and empty folders. It does not install applications or reproduce permissions.

### Find a session by its ID

Look in the bundle copy, so the check proves what the receiver will hold. A Codex rollout lies under `sessions/<year>/<month>/<day>/` or `archived_sessions/`, its file name ends in the thread ID, and its first line is a `session_meta` row whose `payload.id` is that ID. A name ending in `.jsonl.zst` is the same file under Zstandard. A Claude Code transcript lies under `projects/<folder>/` and is named `<session ID>.jsonl`, with the same ID in the `sessionId` of its rows.

Read the first and last complete line of each ID. The first proves whose record it is, and the timestamp of the last shows whether the newest turn is there. An ID with no file, a first line with another ID or a last line cut short is reported by its ID, never by its content.

## Remove verified duplicate payloads

After restoring a regular file bundle, close applications that can write its files or the restored files. Run `agenv machine transfer retire <folder> --out <destination>` to review removal of the duplicate payload, then repeat with the retirement digest. Every recorded destination must still match. Before removing each listed file from the bundle, the command checks both copies again. It keeps the inventory, directories and unlisted files. If interrupted, preview again for the remaining duplicates. Once retirement starts, use the same retirement command to check the destination, since `verify` expects a complete payload. Session bundles stay available for destination app verification.
