# Scoped load

`agenv load --scope <name>` restores only the part of a profile one machine needs, such as a machine image that should carry nothing its work does not use. The part is a scope: `scopes/<name>.json` in the profile's data root, the folder the product manifest declares as `profileLayout.scopes`, checked by [`schemas/scope.schema.json`](../schemas/scope.schema.json). The [contract](CONTRACT.md#scoped-load) points here, `test/load-scope-own.test.mjs` holds the rules for [own copies](#own-copies-on-linux-and-macos), `test/scope-npm-skills.test.mjs` those for [skills an npm package ships](#skills-an-npm-package-ships), `test/uv-extras.test.mjs` those for [uv tools with fewer extras](#uv-tools-with-fewer-extras), and `test/load-scope.test.mjs` every other rule below.

## The scope file

The name is lowercase letters, digits and hyphens. Every key is optional, at least one names something, and no other key is accepted.

| Key | Holds | What a scoped load plans for it |
| --- | --- | --- |
| `$comment` | Prose | Nothing |
| `tools` | Tool ids in the vocabulary `agenv save --select` takes, each one the profile pins under `tools` | Its install or update at the profile's pin. Its configure action (the profile's `settings`), settings files, plugins and list items come only when `files` or `lists` name them; a `settings` configure action has no key here and is never planned. |
| `skills` | Set name to skill names. A set is the folder name of a skill source's checkout: with `skillLinks.discover`, a folder under one of its roots that serves its repository (the folder `prefer` names when several checkouts share one), found without asking GitHub, since an image bakes with no GitHub access; with `skillLinks.sources`, the folder above a listed skills folder. A skill is a folder holding `SKILL.md` at any depth under a skills folder the checkout ships from (its `skills/` folder, or a plugin its marketplace exports), found the way `scripts/link-skills.mjs` finds them. A set named `npm:<package>` is the `skills/` folder of that npm package ([below](#skills-an-npm-package-ships)). | A whole copy in `<home>/.agents/skills/<name>` |
| `files` | Profile paths of `files` or `dirs` entries | The file actions a full load plans for those entries, and no others |
| `lists` | A list key as `src/profiles/lists.mjs` names it (`npmGlobals`, `git`) to the items to restore, spelled as that list's items are spelled; a path may keep its `{HOME}` token, and a uv tool may name fewer of its extras ([below](#uv-tools-with-fewer-extras)) | Only those items, a uv tool with the extras the scope names |

```json
{
  "$comment": "A build machine image: Codex through opencodex on agenv's own node, and the skills its jobs call.",
  "tools": ["node", "codex", "opencodex"],
  "skills": { "example-kit": ["release-notes", "triage"], "other-kit": ["lint-fix"] },
  "files": ["configs/codex/config.toml"],
  "lists": { "npmGlobals": ["example-cli@1.0.0"] }
}
```

A prerequisite of a scoped tool that the scope does not name, such as git for lazycodex, or node for codex on Windows, is never installed or updated: present at any version it satisfies the tool, and missing it is a blocked `out-of-scope` action naming the tool that needs it, with that tool blocked behind it.

A package list's items are spelled as [profile lists](LISTS.md#package-list-spellings) gives them, so a machine image that needs the Rust and Go language servers names `"packageLists.rustupComponents": ["stable-x86_64-unknown-linux-gnu rust-analyzer"]` and `"packageLists.goTools": ["golang.org/x/tools/gopls@v0.16.2"]`. The toolchain a component belongs to, and go itself, are installed first only when the scope also names the profile's `packageLists.rustupToolchains` item or its rustup or Go `packageLists.wingetPackages` item; otherwise the image must already hold them.

`codexPlugins.enabled` returns only with `config.toml`, which a scoped load writes only when its `files` names it. A runner image that takes no `config.toml` and whose sessions need a Codex plugin from a Git or local marketplace names the plugin in `codexPlugins.marketplace` as `<plugin>@<marketplace>`, such as `"codexPlugins.marketplace": ["example-plugin@example-market"]`, and the load adds that marketplace from the address the profile's `codexPlugins.marketplaces` gives it before it adds the plugin ([profile lists](LISTS.md#codex-plugins-from-a-marketplace)).

A scope that is missing, is not JSON, names nothing or fails the schema exits 2 naming its path. So does one naming a tool agenv does not know (the same message `--select` gives), a tool the profile does not pin, a path that is not a `files` or `dirs` entry, a list load does not restore, an item the profile's list lacks on this platform, a uv tool with an extra its profile item lacks or one profile uv tool under two spellings ([below](#uv-tools-with-fewer-extras)), a set that is no skill source's checkout, or an `npm:` set whose package the scope's `lists.npmGlobals` does not name at the version the profile pins.

## uv tools with fewer extras

A scope's `packageLists.uvTools` item names a profile item when the two are equal once both items' extras are set aside, and every extra the scope's item names, compared as PEP 685 normalizes extras, is one the profile item holds. No brackets, or empty brackets `[]`, name the base package. With the profile holding `tidy-lint[toml-support,yaml] python=3.11`, a scope may name it as that, as `tidy-lint[yaml] python=3.11` or as `tidy-lint python=3.11`, so a machine image that needs only a tool's base package can name it after the profile records the tool's extras.

The load plans the scope's spelling with its extras written as save writes them, so it installs only those extras, and the plan line, the digest and the `--json` actions and results show that spelling: `tidy-lint[] python=3.11` plans `tidy-lint python=3.11`. A tool there by its name is there, whatever extras it was installed with, as in an unscoped load. A scope item naming an extra the profile item lacks exits 2, naming the item and each such extra, and so does a profile item the scope names under two spellings. Every other list matches an item only as the profile spells it.

## Skills an npm package ships

A set named `npm:<package>` lists folders under that package's `skills/` folder, as in `"skills": { "npm:example-kit": ["release-notes"] }`. The same scope's `lists.npmGlobals` installs the package, so it must name it at the exact version the profile pins (`example-kit@2.1.0`); a set whose package the profile does not pin at a version, or the scope's list does not name, exits 2 naming the set and the missing item.

After that npmGlobals step, load copies `<prefix>/lib/node_modules/<package>/skills/<name>` into `<home>/.agents/skills/<name>` as it copies a checkout's skill, from the prefix that step installed into: agenv's own node on Linux and macOS ([below](#own-copies-on-linux-and-macos)), the folder `npm root -g` names on Windows. A skill the installed package lacks fails its own step, naming that path, and the rest of the scope applies; when the package is already here at its pin, the plan blocks it as `skill-missing` instead. The plan line reads `skill npm:<package>/<name> at <version>`, and the action holds the version, so the digest binds it.

## Own copies on Linux and macOS

A machine image ships copies of node and Codex of its own, at versions that can move from one boot to the next, so on Linux and macOS a scoped tool on the node tarball route or on an npm route is agenv's own copy at the profile's pin, kept beside the image's ([`src/own-copy.mjs`](../src/own-copy.mjs)):

- node counts as present only when `<home>/.local/share/agenv/tools/node/v<pin>/bin/node` reports its pin. The tarball route installs it there and puts that `bin` folder on the login PATH, as an unscoped load does.
- A tool on an npm route whose npm comes with node (`codex`, `opencodex` and the other adapters built on `adapters/npm-global.mjs`) counts as present only when that folder's `bin/<command>` reports its pin. That folder's `bin/npm` installs it with `--prefix` naming the folder, so it lands in the global prefix of agenv's node whatever an `.npmrc` says, and with that `bin` folder first on the child's PATH, so its install scripts and `#!/usr/bin/env node` launchers run on agenv's node. A scope naming such a tool and not `node` exits 2 before anything is planned.
- The scope's `npmGlobals` items go into the same prefix the same way, `bin/npm install -g --prefix <folder> <item>`, and count as present when its `lib/node_modules` holds them at their versions. The action holds the folder as `own`, and its plan line ends `at <folder>`. A scope naming an npmGlobals item and not `node` exits 2 before anything is planned.
- Every other copy on PATH is asked its version and reported, and is never changed, moved or removed. It neither satisfies nor blocks the scoped tool: the refusal to change another installer's copy or add one beside it does not apply here, since agenv writes only its own folder.
- The plan line of each such tool names its own copy's path, which the action's inputs hold as `own`, so the digest binds it.

On Windows, for any other route and for a tool the scope does not name, a scoped load plans what an unscoped one plans.

## What a scope never restores

Under a scope none of these is planned, whatever the profile holds, and a scope that names one exits 2 before anything is planned, naming each with its reason: any `secrets/` path, `held` records, `signingKeys`, the ignored store (`ignored/`, `ignoredSync`), `backups/`, rollback copies under the state root, desktop launchers, `keepRunning` tasks, `sealedSecrets`, `skillLinks.tasks` and retired-plugin removals. `--scope` with `--include-secrets` exits 2.

## Copies, not links

A scoped machine keeps its skills after the checkouts are deleted, so each skill is copied, never linked. A real folder at the target holding the same files is satisfied and plans nothing. Anything else there, a skill-link junction included, is replaced: the copy is written from the files the plan read into `<home>/.agents/skill-copy-staging.local/`, checked against the plan's folder sha256, and renamed into place. The folder it replaces moves to `rollback/<runId>/` under the state root; a link is removed and what it pointed at, left as it was, is recorded. A `.git` entry is never copied.

A set whose checkout is not here plans a blocked `checkout-missing` action per skill, a skill not found under it `skill-missing`, two folders of that name `skill-ambiguous`, and a skill holding a link `skill-unreadable`. The rest of the scope still runs, and the run exits 5 as it does for any blocked action.

## Plan, digest and receipt

The preview lists only the scope's actions and prints the digest, and `--approve <digest>` applies exactly that plan. The plan holds the scope's name and the sha256 of its file's bytes, so an unscoped digest never applies a scoped plan, nor the reverse, nor one scope's digest another's; a refused approval exits 3 with the current command, whose `--scope <name>` the next line repeats. Without `--scope` a load plans what it planned before, to the digest, and so does a scope naming no `npm:` set and, on Linux and macOS, no npmGlobals item.

The result and its `--json` carry `scope`: `name`, `file`, `sha256` and one receipt per skill with `set`, `name`, `commit` (the checkout's HEAD), `files`, `bytes`, `sha256` and `status` (`planned`, `blocked` or `satisfied` in a preview, the action's result after `--approve`). An `npm:` skill's receipt gives `version`, the package's, where a checkout skill's gives `commit`, and its `files`, `bytes` and `sha256` once its folder was read: `null` in a preview made before the package is here. On Linux and macOS `scope.tools` holds one receipt per own copy: `id`, `pin`, `path`, `version` (what the copy reports, `null` while it is missing), `others` (each other copy's `path` and `version`) and `status` as for a skill. After `--approve` each copy the run installed also carries `launch`, the copy a fresh login shell starts (`path`, `version`, `own`); when that is not agenv's, `warning` names the copy that wins there, and the result repeats it as a `warning:` line. It never fails the load, since an image places its own launchers.

The folder sha256 is taken over the lines `<sha256 of the file>  <relative posix path>`, each ending in a newline, sorted in byte order. With GNU coreutils (Linux, or Git Bash on Windows, whose `sha256sum` marks binary mode with `*`), this reproduces it inside the copied folder for file names without a backslash or a newline:

```sh
find . -type f ! -path './.git/*' -print0 | xargs -0 sha256sum | sed -E 's|^([0-9a-f]{64}) [ *]\./|\1  |' | LC_ALL=C sort | sha256sum
```

Each copy's journal intent names `dir` (the target folder) where a file write's names `file`, with `before` (`null`, `link` or the replaced folder's sha256), `after`, `copy` (the rollback folder) and `link` (what a replaced link pointed at).

The browser screen (`agenv ui`) lists the profile's scopes in its Load direction beside Whole profile, one chosen at a time, each read and checked as `--scope <name>` reads and checks it (`listScopes` in [`src/scope.mjs`](../src/scope.mjs)). A scope that fails shows the sentence `--scope` exits 2 with and cannot be chosen; a chosen one plans and approves what `agenv load --scope <name>` plans and approves, to the digest.
