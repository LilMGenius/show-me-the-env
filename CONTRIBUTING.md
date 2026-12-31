# Contributing

How a change gets from your fork into `agenv`. [`AGENTS.md`](./AGENTS.md) owns the repository map and working rules, and [`docs/PRODUCT.md`](./docs/PRODUCT.md#contributions) owns which contributions the product takes.

## Where to bring it

| What you have | Where it goes |
| --- | --- |
| A tool `agenv` knows does not install, configure or get detected | Run `agenv doctor` first, since a setting on your own computer is often the cause. If the problem stays, `agenv contribute` drafts a redacted issue or pull request and sends nothing until you approve it. The [contribute skill](./skills/contribute/SKILL.md) has the steps, and the capability gap form takes the same draft. |
| A program `agenv` does not know | Open a blank issue with the program's name, its official install page and the platforms you use. `agenv contribute` refuses an id it does not register, so it cannot draft this one. |
| A mistake in the documentation | Open a pull request with the fix, or a blank issue that names the file and the sentence. |
| An environment of your own for the catalog | Open a pull request that adds `profiles/<id>/profile.json` and its entry in [`profiles/index.json`](./profiles/index.json). `node scripts/check-capability.mjs` checks both. Keep it apart from adapter changes. |
| A security problem | Follow [`SECURITY.md`](./SECURITY.md) and keep the details out of public issues. |

Never paste a journal, a settings file, a token, a home path or a host name into an issue or a pull request.

## Set up

You need Git, Node 22 or newer and PowerShell 7 (`pwsh`), which the repository check runs on every platform. Fork the repository on GitHub, then run these lines.

```sh
git clone https://github.com/<you>/show-me-the-env.git
cd show-me-the-env
npm ci --ignore-scripts
git config core.hooksPath hooks
git switch -c <type>/<topic>
node bin/agenv.mjs --help
```

The checkout is the product, never a profile. When you try a command, point `--data-root` at a copy of [`test/fixtures/profile`](./test/fixtures/profile) and `--state-root` at a temporary folder, and stop at the preview, because `--approve` changes the computer you run it on.

## Add an adapter

An adapter is the module that knows one tool. [`adapters/tmux/`](./adapters/tmux/) is a small one to copy, with two package managers and one platform it does not support.

1. Create `adapters/<id>/adapter.mjs` that exports `adapters`. `agenv` finds the folder by itself, so there is no list to add it to. Choose an id no other adapter uses, because a repeated one fails every command that loads the adapters.
2. Declare each operation for each OS. In the tmux adapter, `route` says how Homebrew and apt install it and names the official source, `unsupported` gives the reason Windows has no build, and `notApplicable` says why there is no account to sign in to. Never replace the tool a person chose with another one.
3. Create `adapters/<id>/support.json` with a cell for every OS, architecture and operation, as [tmux's](./adapters/tmux/support.json) has. A route nobody has run is `unverified`, one exercised on fixtures is `experimental`, and `verified` needs evidence from a clean guest.
4. Run `node scripts/support-doc.mjs --write` to put the cells in [`references/support.md`](./references/support.md).
5. Test what the adapter plans on each OS without installing anything, as [`test/terminals.test.mjs`](./test/terminals.test.mjs) does for tmux, and add a scenario with a happy and a failure variant, as [`test/cases/terminals.mjs`](./test/cases/terminals.mjs) does.

`node --test test/inventory.test.mjs` fails while a cell is missing or disagrees with a declaration, and `node scripts/check-capability.mjs` fails a `verified` cell without clean-guest evidence.

## Evidence

A receipt is the JSON file a scenario writes. Commit your change first, since a receipt describes the commit it ran at, and write it to a folder outside the repository.

```sh
node scripts/qa.mjs --case terminals --variant happy --evidence-dir ../receipts
node scripts/qa.mjs --case terminals --variant failure --evidence-dir ../receipts
```

The happy variant has to pass, and the failure variant has to fail on the defects it plants. Those receipts are tier F, which means fixtures. Tier G is a run on a clean guest, and only that raises a cell to `verified`. You do not need a guest to contribute. Leave the cell at `experimental` or `unverified` and say which platforms you could not try.

## Checks to run

The workflows that check pull requests are switched off, so nothing starts when you open one ([their state and the command for each](./AGENTS.md#workflows)). Run these from the checkout and paste the results into the pull request.

| Command | When | Measured time |
| --- | --- | --- |
| `npm ci --ignore-scripts` | once, and after the lockfile changes | 5 s |
| `node --test <file>` for the tests of what you changed | after each change | depends on the file |
| `node scripts/check-capability.mjs` | an adapter, a support cell or a catalog profile changed | 1 s |
| `node scripts/support-doc.mjs --check` and `node scripts/support-table.mjs --check` | support data changed | 1 s |
| `node tools/llms-doc.mjs --check`, after `--write` | README, a skill or a document `llms.txt` lists changed | 1 s |
| `node scripts/markdown-budget.mjs .` | any Markdown changed | 1 s |
| `pwsh -NoProfile -File ./scripts/bootstrap.ps1 -DryRun -DataRoot ./test/fixtures/profile` | a restore step changed | 12 s |
| `node test/hooks/run.mjs` on Windows | `src/hooks`, `hook-dispatch` or `docs/hook-cases` changed | 288 s |
| `pwsh -NoProfile -File ./scripts/verify.ps1 -Mode Repo` | once, before you open the pull request | 205 s on Windows, 37 s on Linux |

The last row was timed on GitHub's runners on 2026-12-10 and the others on one Windows 11 PC on 2026-12-31. A busy computer takes longer.

These failures are known on an unchanged `main`. Name them in the pull request and leave them out of your fix.

- CASE-09 and CASE-28 of the Windows hook suite, which cover hooks started with `python3`, failed on the PC measured above. The cause is not established.
- The process deadline test and CASE-40 can fail while the computer is under load. Run the file again by itself.
- Three skill discovery tests fail when `TEMP` holds a shortened Windows path, one with `~1` in it. Set `TEMP` and `TMP` to the long path.

## Commits and the pull request

- Write the subject as `type(scope): the problem it solves`, with at most 72 ASCII characters. A blank line follows, then one `- ` bullet for each lasting change. With `core.hooksPath` set as above, `hooks/commit-msg` refuses anything else, and `node hooks/commit-range.mjs origin/main..HEAD` checks a whole branch.
- Choose the type by what changes for a user. `feat` and `fix` make a release, and `docs` cannot carry a code change.
- Sign every commit with `git commit -S`. `main` accepts only commits GitHub shows as Verified, so [add your GPG or SSH signing key to your account](https://docs.github.com/en/authentication/managing-commit-signature-verification) first.
- Title the pull request with the subject of its last commit. Once GitHub has given it a number, amend that commit so its subject reads `<title> (#<number>)` and force-push your own branch. The 72 characters include the number. `node hooks/commit-range.mjs --pr-head <commit> <number> "<title>"` checks it.
- Fill in the [pull request template](./.github/PULL_REQUEST_TEMPLATE.md) and remove the sections that do not apply to your change.

## How it lands

The maintainer reviews the branch and pushes its last commit to `main` as a fast-forward, so your signed commits land as you wrote them and GitHub marks the pull request as merged. Nobody uses the merge button, because a squash replaces your commits with one GitHub makes. If `main` has moved, you will be asked to rebase.

A change that needs reworking first can land from the maintainer's own branch. [Pull request #1](https://github.com/LilMGenius/show-me-the-env/pull/1) went that way. Its author stayed the author of the commit, and the pull request was closed with a comment that says what changed and why.
