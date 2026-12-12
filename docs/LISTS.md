# Profile lists

A profile manifest's lists name what a load installs or sets one item at a time: npm and uv packages, PATH folders, skill sources, plugins, extensions. [`src/lists.mjs`](../src/lists.mjs) holds one reader and one installer per list, and its `COVERAGE` says for every top-level section what save and load do with it. This page owns who writes each list, the `agenv lists` command, and how each package list spells its items; the [contract](CONTRACT.md#snapshot-boundary) points here.

## Who writes a list

| Lists | Written by | How an item joins or leaves |
| --- | --- | --- |
| Each `packageLists.<manager>`, `ghExtensions`, `vscodeExtensions`, the plugin, MCP, connector and Chrome extension lists | `agenv save` | Save reads the list from the program or file that owns it and writes it whole, once the manifest names the list. |
| `npmGlobals`, `pathEntries`, `skillPackages` | the person, through `agenv lists` | Save never adds to them. It re-pins an `npmGlobals` item to the version npm reports and drops one npm no longer lists; the other two it leaves as written. |

## agenv lists

`agenv lists add <key> <item>` and `agenv lists remove <key> <item>` change one item of a list the person writes. For a list save fills they take no item and start or stop keeping the whole list, since save reads a list only once the manifest names it. [`src/profile-lists.mjs`](../src/profile-lists.mjs) owns the rules and [`test/lists-command.test.mjs`](../test/lists-command.test.mjs) checks them.

- The preview prints each line of `manifest.json` the change takes out (`- <line number> <text>`) and writes (`+ ...`), and a digest; `--approve <digest>` writes only that change and commits nothing. A new item takes the indentation of the list's last item and the file's line ends, one added to an empty list opens it onto lines of its own, and taking out the only item closes the list as `[]`, so an add and the remove after it give back the same bytes. Every other byte stays as it was.
- The digest binds the manifest's bytes, so after any change to the file, or with a digest printed for another change, `--approve` exits 3 and writes nothing.
- `npmGlobals` takes `<name>@<x.y.z>`, the exact version load installs, since a name alone never reads back as installed; remove takes the item or the package name. A package a pinned tool installs stays in that pin and is refused.
- `pathEntries` takes a folder from a home token (`{HOME}/go/bin`) or an absolute path every machine shares. A relative path, or one under this machine's home, exits 2; the second names its `{HOME}` spelling. Slashes and a trailing separator do not make a second entry.
- `skillPackages` takes a source address and stores `{ "source": <address> }`; two spellings of one repository (a `.git` suffix, letter case) are one source.
- It exits 2 for an item the list already holds (add) or lacks (remove), an item for a list save fills, any other key with what keeps it (`tools` is `agenv save --select`), and a data root that is not a profile: no `manifest.json`, one that fails the profile schema, or agenv's own product manifest.

## Package list spellings

`packageLists.rustupComponents` holds one item per toolchain and component, `<toolchain> <component>`, as `stable-x86_64-pc-windows-msvc rust-analyzer`. Save reads every component of every toolchain `rustup toolchain list` names, with `rustup component list --installed --toolchain <toolchain>`, so it also keeps the ones a toolchain install brings, and a load adds those where a machine's rustup profile installs fewer. The toolchain's own target is cut from each name, so the item names the component as `rustup component add` takes it; a cross target's component, such as `rust-std-wasm32-unknown-unknown`, keeps its target. A toolchain `rustup toolchain link` added has no components and is passed over. Load runs `rustup component add --toolchain <toolchain> <component>` for each one missing, after that toolchain's install when the same load installs it ([`test/rustup-components.test.mjs`](../test/rustup-components.test.mjs)).

`agenv save` keeps the source of each uv tool installed from git or a URL, read from uv's receipt (`<uv tool dir>/<name>/uv-receipt.toml`), as `<name> from=<source> python=X.Y`; a tool from PyPI keeps `<name> python=X.Y`, so an unchanged machine saves an unchanged profile. The extras the receipt's own requirement names join the first word as `<name>[a,b]`, each normalized as PEP 685 does (lowercase, every run of `-`, `_` and `.` one `-`), sorted and joined with commas; a tool installed without extras saves as before. The receipt's other requirements, what `--with` added, are not saved, so a load installs the tool without them. A receipt save cannot read keeps the tool's earlier spelling, and one naming a path on this machine keeps its extras without that path, each with a `list packageLists.uvTools:` line saying so.
