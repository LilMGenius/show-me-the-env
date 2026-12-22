# Transfer selected folders offline

Use a private local disk or removable drive. The transfer is separate from the profile. It does not contact another machine, run a sync job or change what save and load do. Files are stored as plaintext. Choose a disk you control and review the selected folders for sensitive material first.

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

Apply the same exclusions to extra roots, manual inventories, comparisons and copies. Prune the directory before enumerating, hashing or transferring its contents. Preserve source files, package manifests, lockfiles and similarly named user files such as `node_modules.md`. Plan to reinstall from those inputs on the destination using the project's package manager, for example `npm ci` for a trusted npm project with a matching lockfile. Restore does not run that command.

## Verify and recover

```sh
agenv machine transfer verify ./trip
agenv machine transfer restore ./trip --out ./recovered
```

Compare the inventory SHA-256 with the one you kept. Verification checks the receipt, listed files and empty directories. A matching checksum alone cannot tell you who created a transfer.

Use Windows to verify and restore files with zone data. A missing, changed or additional file stream prevents a match. The stream checks cover ordinary files only. They do not cover session bundles or directory streams. The transfer does not reproduce access control lists.

For older ordinary transfers (format 1), `verify` checks the main file contents and returns exit 3 with `streamVerification` set to `unverified`. The old inventory cannot establish which streams the originals had. You can still preview and restore the files. On Windows the approval includes any surviving zone data for the files to copy. Keep the old transfer after recovery. Retirement is disabled for it on every platform.

Choose an existing destination outside the transfer folder. The preview reads the destination and writes nothing. Exit 3 means files or folders are missing. Review the destination and repeat the restore command with the printed `--approve` value. This approval binds the inventory, destination and missing paths. Matching files stay in place. A conflict or changed approval stops the restore with exit 4.

On Windows, if a recorded path lands in your home folder's physical Desktop and Windows displays a different Desktop folder, restore reports both paths. Restored files follow their recorded paths under the destination you chose.

The command never replaces or removes existing files. If a copy is interrupted, use a new folder for another pack. For a partial restore, run the preview again. If a file conflicts, keep it and choose another destination. Restore copies ordinary file contents and empty folders. It does not install applications or reproduce permissions.

## Remove verified duplicate payloads

After restoring a regular file bundle, close applications that can write its files or the restored files. Run `agenv machine transfer retire <folder> --out <destination>` to review removal of the duplicate payload, then repeat with the retirement digest. Every recorded destination must still match. Before removing each listed file from the bundle, the command checks both copies again. It keeps the inventory, directories and unlisted files. If interrupted, preview again for the remaining duplicates. Once retirement starts, use the same retirement command to check the destination, since `verify` expects a complete payload. Session bundles stay available for destination app verification.
