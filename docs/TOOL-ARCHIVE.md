# Tool archives from a file

`agenv load --tool-archive <tool>=<file>`, repeatable, installs a tool's planned download from a file the person brought, for a machine that cannot reach the host the tool downloads from, such as a sandbox that reaches the npm registry but not nodejs.org. [`src/tool-archive.mjs`](../src/tool-archive.mjs) owns it and [`test/tool-archive.test.mjs`](../test/tool-archive.test.mjs) checks it.

The file is checked against the sha256 agenv itself carries for that download: the digest of the fetch or script step the tool's install or update action already plans, such as the SHASUMS256.txt value [`adapters/node/adapter.mjs`](../adapters/node/adapter.mjs) holds for each node tarball. No digest comes from the profile or the command line, so the flag never widens what agenv trusts. The same bytes are installed with or without it, so the plan and its approval digest stay the same, and the approve command load prints repeats every `--tool-archive`. The preview line of that action ends `with its archive from <file>`, and `--json` gives the action an `archive` entry with the file, its sha256 and the address it stands in for.

On the approve run the file is copied into the download cache under its digest and hashed again there, and [`src/download.mjs`](../src/download.mjs) hashes a cache hit once more before use, so the step makes no request. A file that changed after the check exits 4 before any action runs, and nothing enters the cache.

A tool the load holds at its pinned version already, as on a machine a bake script loads again, plans no install, so its file is not used: the load says so in one line naming the file and goes on as it would without the flag.

`agenv load` exits 2, naming the flag and the file, before anything is applied and before the journal opens, when:

- the value is not `<tool>=<file>`;
- the file is missing or unreadable;
- the file's sha256 differs from the digest agenv carries, and both digests are named;
- the load does not plan that tool at all, or its install or update is blocked, and its reason is named;
- the action's route downloads nothing, or reads the digest of what it downloads from the network when it runs, so agenv carries none; the route is named.
