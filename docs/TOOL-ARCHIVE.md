# Tool archives from a file

`agenv load --tool-archive <tool>=<file>`, repeatable, installs a tool's planned download from a file the person brought, for a machine that cannot reach the host the tool downloads from, such as a sandbox that reaches the npm registry but not nodejs.org. [`src/tool-archive.mjs`](../src/tool-archive.mjs) owns it and [`test/tool-archive.test.mjs`](../test/tool-archive.test.mjs) checks it.

The file is checked against the sha256 agenv itself carries for that download: the digest of the fetch or script step the tool's install or update action already plans, such as the SHASUMS256.txt value [`adapters/node/adapter.mjs`](../adapters/node/adapter.mjs) holds for each node tarball. No digest comes from the profile or the command line, so the flag never widens what agenv trusts. The same bytes are installed with or without it, so the plan and its approval digest stay the same, and the approve command load prints repeats every `--tool-archive`. The preview line of that action ends `with its archive from <file>`, and `--json` gives the action an `archive` entry with the file, its sha256 and the address it stands in for.

On the approve run the file is copied into the download cache under its digest and hashed again there, and [`src/download.mjs`](../src/download.mjs) hashes a cache hit once more before use, so the step makes no request. A file that changed after the check exits 4 before any action runs, and nothing enters the cache.

A tool the load holds at its pinned version already, as on a machine a bake script loads again, plans no install, so its file is not used: the load says so in one line naming the file and goes on as it would without the flag.

`agenv load` exits 2, naming the flag and the file, before anything is applied and before the journal opens, when:

- the value is not `<tool>=<file>`, `uv:<name>=<wheel>` or `skills:<source>=<archive>`;
- the file is missing or unreadable;
- the file's sha256 differs from the digest agenv carries, and both digests are named;
- the load does not plan that tool or list item at all, or its install or update is blocked, and its reason is named;
- the action's route downloads nothing, or reads the digest of what it downloads from the network when it runs, so agenv carries none; the route is named;
- a wheel is not named as a wheel is, or is of another distribution than `<name>`, and both names are named;
- a wheelhouse holds no wheel of `<name>` or two of them, which are named, or an entry that is not a `.whl` file at its top level (a folder, a link, a file in a folder or any other file), which is named;
- an archive is neither a `.tar.gz` nor a `.zip`, or holds a path that leaves it, a link, a file outside a folder, a folder without `SKILL.md` or no folder at all.

## List items from a file

Two key forms take the file of a manifest list item, for which agenv carries no digest. [`test/uv-sources.test.mjs`](../test/uv-sources.test.mjs), [`test/uv-extras.test.mjs`](../test/uv-extras.test.mjs) and [`test/skill-archives.test.mjs`](../test/skill-archives.test.mjs) check them.

- `--tool-archive uv:<name>=<wheel>` installs the `packageLists.uvTools` item named `<name>` from that wheel, as `uv tool install --from <wheel> <name> --python X.Y`, in place of its `from=` source or the package index; an item with extras installs as `uv tool install --from '<name>[a,b] @ <file URL of the wheel>' <name> --python X.Y`. The wheel's distribution, read from its file name as uv reads it, must be `<name>` as package indexes compare names. uv still resolves the wheel's dependencies from the package index.
- `--tool-archive uv:<name>=<wheelhouse>`, a file whose name does not end in `.whl`, takes a `.zip` or `.tar.gz`, told by its bytes, whose every entry is a `.whl` file at its top level: exactly one wheel of `<name>`, by its distribution name compared as package indexes compare names, and any number of other wheels, such as the ones its extras need. The load unpacks it into `<download cache>/archives/<sha256>/wheelhouse` and installs `uv tool install --no-index --find-links <that folder> <name>[a,b] --python X.Y`, with the item's extras and Python, so uv asks no package index, and the wheelhouse must hold every wheel the tool and its extras need.
- `--tool-archive skills:<source>=<archive>` installs the `skillPackages` item whose source is `<source>` from a `.tar.gz` or `.zip` holding the folders the skills CLI would write for it, each at the archive's top level with its `SKILL.md`; a repository whose `SKILL.md` sits at its root is one such folder. Each goes into `<home>/.agents/skills/<folder>` as a scoped skill copy does, replacing what is there as the skills CLI does, and the source joins `~/.agents/.skill-lock.json`, which that list reads, so npx never runs and nothing reaches the network.

The wheel's sha256, the wheelhouse's sha256 with the file names of its wheels, or each folder's sha256 computed as a [scoped skill folder's](SCOPES.md#plan-digest-and-receipt), goes into the item's action instead. Its preview line ends `with its archive from <file> (wheel sha256 <sha256>)`, `(wheelhouse sha256 <sha256>: <wheel>, ...)` or `(skill <folder> sha256 <sha256>, ...)`, `--json` gives the action an `archive` entry (`file`, `sha256`, and the wheel's `distribution` and `version`, with a wheelhouse's `wheels`, or each folder's `name`, `files`, `bytes` and `sha256` under `skills`), and the digest binds it, so the preview and `--approve` must be given the same file. On the approve run the file is copied into the download cache under its sha256, keeping its name, and hashed again, as a tool's file is; a wheelhouse is read and hashed again, and unpacked from those bytes. An item already here leaves its file unused, said in one line, and an item given no file installs as before, with the same digest.
