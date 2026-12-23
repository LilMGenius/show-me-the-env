# Transfer selected folders offline

Use a private local disk or removable drive. The transfer is separate from the profile. It does not contact another machine, run a sync job or change what save and load do. Files are stored as plaintext. Choose a disk you control and review the selected folders for sensitive material first.

## Choose the route before copying

```sh
agenv machine transfer plan ./trip --root Photos --root Documents/Letters
```

Run the plan on the smallest required roots before hashing, compressing or sending files. It prunes the same named exclusions as pack, then reports candidate file counts, main-stream bytes, the largest file and space available on the destination volume. It reads directory entries and metadata only. Files can still be excluded later by the contents and stream checks. Compare the result with free space and the drive's file-size limits.

When a network copy is an option, estimate its transfer time from these bytes and measured throughput. Include the time to prepare and verify each route. If a local or removable drive is faster and someone must connect or carry it, request that action when choosing the route. Give them the selected roots, the exclusions and the destination. Continue with work that does not depend on the copy while they move it. When the drive is already attached, pack directly to it to avoid writing a second full bundle first.

The plan reports when Git metadata is excluded. For a Git checkout you can fetch again, carry only work that the remote and verified destination do not hold. Preserve needed local refs, stash, uncommitted changes and untracked assets separately. A linked worktree's `.git` pointer depends on the parent repository's Git directory. A bulk copy of the worktree folders alone cannot recover that history. Use the parent repository and its worktree registrations to locate what each folder holds before either source is retired.

## Make a copy

```sh
agenv machine transfer pack ./trip --root Photos --root Documents/Letters
agenv machine transfer verify ./trip
```

Each `--root` selects a folder below your home. Use forward slashes. Packing writes immediately to a new folder whose parent already exists. The transfer cannot be inside the selection. Keep the printed inventory SHA-256 separately. Carry the entire folder, including `01-Files` and `02-Reports`.

The inventory counts exclusions. The command skips links, multiply linked files, special files, OneDrive folders, common build caches, profile and credential paths and files containing recognized secret patterns. This filter cannot identify every secret or a network mount presented as a local disk. Use only local, unsynced paths. Close applications that might edit the files while you copy them.

On Windows, ordinary file transfers use Windows PowerShell to enumerate file streams. They keep the exact bytes of `Zone.Identifier` on a drive that supports named streams. A file with any other named stream or a recognized secret in the zone data is excluded as a whole. Review the exclusion count and keep the originals. The byte count covers the main file contents. The inventory records a separate SHA-256 for the zone data or its explicit absence.

## Project dependencies

Packing skips installed dependencies such as `node_modules` at every depth before reading their contents. The inventory records one `rebuild` exclusion per skipped directory and omits its path. The exclusion count includes other reasons too. An explicit root inside an excluded directory is rejected.

Apply the same exclusions to extra roots, manual inventories, comparisons, archives and USB copies. Prune the directory before enumerating, hashing or transferring its contents. Preserve source files, package manifests, lockfiles and similarly named user files such as `node_modules.md`. Plan to reinstall from those inputs on the destination using the project's package manager, for example `npm ci` for a trusted npm project with a matching lockfile. Restore does not run that command.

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

## Remove verified duplicate payloads

After restoring a regular file bundle, close applications that can write its files or the restored files. Run `agenv machine transfer retire <folder> --out <destination>` to review removal of the duplicate payload, then repeat with the retirement digest. Every recorded destination must still match. Before removing each listed file from the bundle, the command checks both copies again. It keeps the inventory, directories and unlisted files. If interrupted, preview again for the remaining duplicates. Once retirement starts, use the same retirement command to check the destination, since `verify` expects a complete payload. Session bundles stay available for destination app verification.
