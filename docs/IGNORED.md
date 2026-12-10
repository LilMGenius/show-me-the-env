# Keeping the files git ignores

Some of what a person writes lives in files a repository's ignore rules leave out: a task ledger, evidence from a test run, scratch notes. They exist on one machine only. `agenv ignored` copies the ones you choose into your profile, which is your own private repository, and puts them back on another machine.

## Use

- `agenv ignored --root <folder> [--root <folder>]... [--class <names>] [--classes <file>]` lists what it would copy and a digest and writes nothing. `--approve <digest>` writes exactly that. Repositories are found under each root, up to four folders deep: a main checkout (a `.git` folder) or a worktree on a branch. The search stops at a repository, so a repository cloned inside another is never read as part of it, and it never enters a folder whose name holds `.local` (a scratch clone or a landing copy) or a worktree on no branch, which the preview counts as left out. A repository git cannot list stops the run with its name.
- `agenv ignored --restore --root <folder>...` lists what is missing on this machine and a digest; `--approve <digest>` puts it back. A file that already exists and differs is kept as it is and reported.
- `--data-root <profile>` (or `AGENV_DATA_ROOT`) names the profile. Copies go to `ignored/<repository path under its root>/<file>` beside `ignored/manifest.json`, a list of `{ path, class, bytes, sha256 }` with relative paths only. Nothing is sent anywhere: publishing the profile is your own git push.

## Classes

A class is a name and a list of file patterns. A pattern without a slash matches a file name at any depth; with a slash it starts at the repository root, a leading slash only anchoring it as in `.gitignore`, `**` crosses folders and `*` does not. The defaults are `ledger` (`/TODO*.md`, `/PLAN*.md`: a ledger lives at the repository root, so a ledger-shaped copy inside an evidence folder is evidence), `evidence` (`evidence/**`, `**/evidence/**`) and `notes` (`NOTES*.md`, `notes/**`, `scratch/**`). `--classes <file>` replaces them with a JSON object such as `{ "memos": ["memo/*.md"] }`, and `--class ledger,notes` uses only the named ones. git is asked only for paths a class can match, so it never walks a folder no class reaches into. A broad class on a large machine can match a lot (an evidence folder of screenshots), so look at the counts before approving.

## What is never copied

Dependency and build folders (`node_modules`, `dist`, `build`, `target` and the like); a file named or written like a secret (a key file, `.env`, a token in its text); a file that is not text; a file over 2 MiB, a size chosen because a ledger or note is far smaller and a larger text file is nearly always a dump. The preview says how many of each were left out.

## Where it may go

The profile must be a private GitHub repository. A public one, one GitHub cannot name, or a folder with no origin remote receives nothing, as for secrets.

The first copy also writes `ignored/.gitignore` (`!*`) and `ignored/.gitattributes` (`* -text`): a kept file is often named like scratch (`TODO.local.md`) and a profile's own ignore rules keep such names out, and git must keep each copy's bytes, line endings included, since a restore elsewhere compares them with the manifest's hash.

## Keeping runners the same

A runner takes work from the person's own machine and holds no sign-in, key or token ([MACHINES.md](./MACHINES.md#rules)), so it is never given the profile. `scripts/ignored-sync.mjs` runs on the person's machine: it collects with `agenv ignored` (preview, then that digest), then commits, pushes and sends only the files `ignored/manifest.json` lists, with the manifest and the store's two rules. A file anything else left in `ignored/` stays on disk, out of every commit and away from every runner, and is named in the log; a listed file missing from the folder stops the commit and the send, so each runner keeps its last good copy. Each runner gets a commit whose whole tree is those files, built in a temporary index and kept as the profile's local ref `refs/agenv/ignored-mirror`. The commit lands in `<runner root>/ignored` by git's push-to-checkout, so a runner reads `<runner root>/ignored/<repository>/<file>` with the manifest beside it, and every file the manifest lists is then hashed on the runner and compared.

The person's machine is the only writer. Push-to-checkout refuses while a runner changed or added a file there; the script then copies each such file into `<runner root>/ignored-kept/<time>/`, checks the copy, names it in its log and replaces the runner's copy, so an edit made on a runner is kept for its owner and never lost. Work done on a runner reaches a ledger the way any runner result does, through the person's machine.

The profile's `ignoredSync` section names what it keeps and where it goes: `{ "roots": ["{HOME}/Desktop"], "classes": "ledger", "runners": { "root": "C:/runner", "hosts": ["<ssh alias>"] } }`. `scripts/repair-ignored-sync-task.ps1` registers the hidden `agenv-ignored-sync` task (the product manifest's `tasks.ignoredSync`) that runs an installed copy hourly at minute 10, after the skill link tasks at minutes 0 and 5 have reached the same runners, and `verify.ps1 -Mode Live` fails while it is missing or differs. A commit the task cannot sign without asking for a passphrase is left undone and named in its log, since a hidden task cannot answer the prompt; the runners still receive the files.
