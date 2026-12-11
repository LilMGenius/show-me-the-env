# Profile tags

Owner of the profile tag rules the [contract](./CONTRACT.md#profile-tags) points to; `node --test test/profile-tags.test.mjs` holds them.

An approved save into the snapshot repository (no `--data-root` and no `AGENV_DATA_ROOT`) commits and pushes, and the commit it makes is tagged `YYYYMMDD-HHMMSS`: the second the commit was made, zero-padded, in the profile's time zone. The tag is pushed to `origin` right after the branch. A save into a named data root writes files and commits nothing, so it makes no tag; tag a commit made there by hand with `agenv tags create`. A save that changed nothing commits nothing and makes no tag. Tags are lightweight and never signed, so tagging never asks for a key. show-me-the-env's own release tags (`v0.x`) belong to this repository and are unrelated.

A second save within the same second, or any save whose second already names a tag here or on `origin`, is dated one second later, and its tag with it. Every save keeps its own tag, a tag's name always equals its commit's time, and names stay in commit order.

After tagging, the save keeps only the newest `snapshotTags.keep` tags whose names match `^\d{8}-\d{6}$`, newest by name, which is time order, and deletes the older ones here and on `origin`. It counts the tags here and on `origin` together, so machines that save into one profile converge on the same set. A tag with any other name (`v1`, `image-2026-12`) is never touched, which is how a person keeps one for good.

| Key in the profile's `manifest.json` | Default | Meaning |
| --- | --- | --- |
| `snapshotTags.keep` | 30 (the product manifest's `snapshotDefaults.tagKeep`) | How many of the newest tags are kept. A whole number of at least 1; anything else stops every command that reads the profile with exit 2 naming the key. |
| `snapshotTags.timeZone` | the zone of the machine that saves | The IANA zone names are written in, such as `UTC` or `Europe/Berlin`. A zone the runtime does not know exits 2 naming the key. |

The keys live in the profile manifest rather than in a per-machine file under the state root because retention acts on the shared `origin`. Every machine that saves into a profile must keep the same number, or the one with the smallest number deletes tags the others keep, and must name tags in one zone, or the names stop sorting in time order. Set `timeZone` once machines in different zones save into one profile. Changing a key is a profile change like any other: commit it, and the next save or `agenv tags` reads it.

`agenv tags` lists every tag of the pattern, newest first, with its commit, its commit time in the zone and whether it is here, on `origin` or both, then the kept number and zone, what `prune` deletes now and what the next save, which adds one tag, deletes. `agenv tags create [--commit <rev>]` tags one commit (default the profile's `HEAD`) with the second that commit was made, here and on `origin`, and prunes nothing, so a tag put on an older commit stays until the next prune or save. `agenv tags prune` deletes the tags beyond `keep`. Both print a preview with a digest and act only with `--approve <digest>`. The data root is chosen as save chooses it. Exit codes: 0 listed, done, or nothing to do; 2 an invalid key, word or commit, or a data root that is not the top of a git repository; 3 a preview awaiting approval or a digest that is not the current preview's; 4 the name is already held by another commit made in the same second; 5 a git step failed.

A machine image built from a profile picks one tag and records its commit hash: retention deletes the tag once `keep` newer ones exist, while the commit stays in the profile's history.
