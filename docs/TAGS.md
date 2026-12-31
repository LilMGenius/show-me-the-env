# Profile tags

Owner of the profile tag rules the [contract](./CONTRACT.md#profile-tags) points to; `src/profile-tags.mjs` is their one implementation and `node --test test/profile-tags.test.mjs test/profile-tags-sync.test.mjs test/profile-tags-workflow.test.mjs` holds them.

Every commit on a profile repository's default branch gets a tag, whatever machine, program or person made it: `agenv save`, the hourly ignored-file sync, a commit by hand or on the web, a squashed history force-pushed. The push is the one owner, since every commit reaches the remote through a push and no hook on one machine sees them all: a [workflow](#adding-the-workflow-to-a-profile-repository) in the profile repository runs `agenv tags sync` on every push to its default branch. `agenv save` commits and pushes only; it neither tags nor deletes a tag. Tags are lightweight and never signed, so tagging never asks for a key. show-me-the-env's own release tags belong to this repository and are unrelated.

## Names

A tag is named for its commit's committer time in the profile's `snapshotTags.timeZone`, as a semver version `v<major>.<minor>.<patch>`: major is the year minus 2000, minor is `month * 100 + day`, patch is `hour * 10000 + minute * 100 + second`, each a plain number with no leading zero. 2026-12-11 12:11:57 is `v26.1211.121157`, 2027-01-05 09:30:00 is `v27.105.93000`, 2027-01-05 00:00:07 is `v27.105.7`, and midnight gives patch 0. Semver order of these names is time order and their text order is not (as text, `v27.930.235959` of 30 September sorts after `v27.1001.0` of 1 October), so every rule orders tags by their three numbers. A name is of this shape when it matches `^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$` and decodes to a real date and time; `v1`, `v1.2.3` and every other name are never touched, which is how a person keeps a tag for good.

Naming needs `snapshotTags.timeZone`: the workflow runs on a UTC machine, so a zone taken from the machine would write UTC names. Without it `sync` and `create` exit 2 naming the key.

## Which commits

`sync` tags the commits the checked-out `HEAD` reaches that no tag of the shape reaches yet (`git rev-list HEAD --not <each tagged commit>`), the newest `snapshotTags.keep` of them at most, named oldest first. A name another commit already holds moves to the next free second (`v26.1211.121158` after `v26.1211.121157`), so two commits made in one second get names one second apart, in commit order. A commit that carries a tag of the shape is never tagged again, by `sync` or by `create`. With no tag yet that is the newest `keep` commits; a squashed history force-pushed gets its one tag the same way, and the tags of the old history age out by retention. A shallow clone stops `sync` with exit 2, since its history ends before the commits the tags reach.

## Retention

After tagging, only the newest `snapshotTags.keep` tags of the shape stay, newest by semver order, counted here and on `origin` together and deleted from both, so every run converges on the same set. A new name that would itself fall beyond them is not made.

## The old shape

Saves used to tag their own commits `YYYYMMDD-HHMMSS`. `sync` renames each such tag to the new shape on the same commit, from the digits of its name (`20261211-121157` becomes `v26.1211.121157`), and deletes the old name here and on `origin`; a commit that already carries a tag of the shape keeps that one. Commits before an old tag are reached by it and get no tag of their own. `sync` is the only path that touches an old name: retention and `prune` count the new shape alone, and an old name whose new one would fall beyond `keep` is deleted with no new name.

## Settings

| Key in the profile's `manifest.json` | Default | Meaning |
| --- | --- | --- |
| `snapshotTags.keep` | 30 (the product manifest's `snapshotDefaults.tagKeep`) | How many of the newest tags are kept. A whole number of at least 1; anything else stops every command that reads the profile with exit 2 naming the key. |
| `snapshotTags.timeZone` | none for tag names; log days use the machine's zone | The IANA zone names are written in, such as `Asia/Seoul` or `Europe/Berlin`. `sync` and `create` exit 2 without it, and a zone the runtime does not know exits 2 naming the key. |

The keys live in the profile manifest because retention acts on the shared `origin` and each run reads the profile from the repository it tags, so every run keeps the same number and writes names in one zone. Changing a key is a profile change like any other: commit and push it, and the run that push starts reads it.

## Adding the workflow to a profile repository

Set `snapshotTags.timeZone` in the profile's `manifest.json` first. Then copy [`templates/tag-commits.yml`](../templates/tag-commits.yml) into the profile repository and push it:

```sh
mkdir -p .github/workflows
curl -fsSL https://raw.githubusercontent.com/LilMGenius/show-me-the-env/main/templates/tag-commits.yml -o .github/workflows/tag-commits.yml
git add .github/workflows/tag-commits.yml && git commit -m "ci(tags): tag every commit the push brings" && git push
```

That push starts the first run: it renames the old tags and tags the newest `keep` commits no tag reaches. The workflow runs on every push to the default branch, whatever its name, and by hand (`workflow_dispatch`). Its runs wait in one queue that is never cancelled, so two runs never race for a name and a failed run is repaired by the next. It declares `contents: write`, checks out the whole history and holds no rule: it runs `npx -y show-me-the-env@latest tags sync --data-root . --json`, reads the digest from that preview and runs the same command with `--approve <digest>`. A private repository whose hosted Actions minutes are blocked sets the repository variable `RUNNER_MODE=self-hosted` and registers a self-hosted Linux runner to it; the job then runs there, and its last step removes the profile checkout, which holds secrets, whatever happened before it.

## Commands

`agenv tags` (`list`) shows every tag of the shape, newest first, with its commit, its commit time in the zone and whether it is here, on `origin` or both; then the kept number and zone, what `prune` deletes now and what the next `sync` from this checkout tags, renames and deletes; then the old-shape tags and the other names. `agenv tags sync` does what this page describes. `agenv tags create [--commit <rev>]` tags one commit by hand (default the profile's `HEAD`) with the name `sync` would give it, here and on `origin`, and prunes nothing. `agenv tags prune` deletes the tags beyond `keep`. `sync`, `create` and `prune` print a preview with a digest, exit 3, and act only with `--approve <digest>`; `--json` gives a script the preview and its digest. Each changes `origin` first, in one atomic push, then the tags here. The data root is chosen as save chooses it. Exit codes: 0 listed, done, or nothing left to do; 2 an invalid key, word or commit, no `snapshotTags.timeZone` for `sync` or `create`, a shallow clone, or a data root that is not the top of a git repository; 3 a preview awaiting approval or a digest that is not the current preview's; 5 a git step failed, a refused push among them, with git's words.

A machine image built from a profile picks one tag and records its commit hash: retention deletes the tag once `keep` newer ones exist, while the commit stays in the profile's history.
