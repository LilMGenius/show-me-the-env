# Keeping the files git ignores

Some of what a person writes lives in files a repository's ignore rules leave out: a task ledger, evidence from a test run, scratch notes. They exist on one machine only. `agenv ignored` copies the ones you choose into your profile, which is your own private repository, and puts them back on another machine. By default it keeps one thing: the ledgers at the root of each repository.

## Use

- `agenv ignored --root <folder> [--root <folder>]... [--class <names>] [--classes <file>]` lists what it would copy and a digest and writes nothing. `--approve <digest>` writes exactly that. Repositories are found under each root, up to four folders deep. The search stops at a repository, so a clone or worktree kept inside one is not read a second time, and it skips folders whose name starts with a dot (a clone parked in `.local`).
- `agenv ignored --restore --root <folder>...` lists what is missing on this machine and a digest; `--approve <digest>` puts it back. A file that already exists and differs is kept as it is and reported.
- `--data-root <profile>` (or `AGENV_DATA_ROOT`) names the profile. Copies go to `ignored/<repository path under its root>/<file>` beside `ignored/manifest.json`, a list of `{ path, class, bytes, sha256 }` with relative paths only. Nothing is sent anywhere: publishing the profile is your own git push.

## Classes

A class is a name and a list of file patterns. A pattern with a leading slash (`/TODO*.md`) matches only at the repository root. A pattern without a slash matches a file name at any depth; with a slash inside it starts at the repository root. `**` crosses folders and `*` does not.

The default is the `ledger` class, `/TODO*.md` and `/PLAN*.md` at a repository root. Matching a ledger name at any depth reached 76,162 files on one machine, because it also read worktrees, parked clones and evidence folders; the root ledgers of the repositories checked out there came to about 200 files and 10.5 MB. Two more classes are named, not default: `--class evidence` (`evidence/**`, `**/evidence/**`) and `--class notes` (`NOTES*.md`, `notes/**`, `scratch/**`); `--class ledger,notes` picks several. `--classes <file>` replaces all of them with a JSON object such as `{ "memos": ["memo/*.md"] }`. A broad class on a large machine can match a lot (an evidence folder of screenshots), so look at the counts before approving.

## What is never copied

Dependency and build folders (`node_modules`, `dist`, `build`, `target` and the like); a file named or written like a secret (a key file, `.env`, a token in its text); a file that is not text; a file over its class's size limit, 2 MiB for every class but the ledger and 8 MiB for a ledger, since the largest root ledger measured was 4.4 MiB and a larger text file is nearly always a dump. The preview says how many of each were left out.

## Where it may go

The profile must be a private GitHub repository. A public one, one GitHub cannot name, or a folder with no origin remote receives nothing, as for secrets.
