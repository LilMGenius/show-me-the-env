# Scoped load

`agenv load --scope <name>` restores only the part of a profile one machine needs, such as a machine image that should carry nothing its work does not use. The part is a scope: `scopes/<name>.json` in the profile's data root, the folder the product manifest declares as `profileLayout.scopes`, checked by [`schemas/scope.schema.json`](../schemas/scope.schema.json). The [contract](CONTRACT.md#scoped-load) points here, and `test/load-scope.test.mjs` holds every rule below.

## The scope file

The name is lowercase letters, digits and hyphens. Every key is optional, at least one names something, and no other key is accepted.

| Key | Holds | What a scoped load plans for it |
| --- | --- | --- |
| `$comment` | Prose | Nothing |
| `tools` | Tool ids in the vocabulary `agenv save --select` takes, each one the profile pins under `tools` | Its install or update at the profile's pin. Its configure action (the profile's `settings`), settings files, plugins and list items come only when `files` or `lists` name them; a `settings` configure action has no key here and is never planned. |
| `skills` | Set name to skill names. A set is the folder name of a `skillLinks.sources` checkout, the folder above its skills folder; a skill is a folder holding `SKILL.md` at any depth under it, found the way `scripts/link-skills.mjs` finds them. | A whole copy in `<home>/.agents/skills/<name>` |
| `files` | Profile paths of `files` or `dirs` entries | The file actions a full load plans for those entries, and no others |
| `lists` | A list key as `src/lists.mjs` names it (`npmGlobals`, `git`) to the items to restore, spelled as that list's items are spelled; a path may keep its `{HOME}` token | Only those items |

```json
{
  "$comment": "A build machine image: Codex through opencodex and the skills its jobs call.",
  "tools": ["codex", "opencodex"],
  "skills": { "example-kit": ["release-notes", "triage"], "other-kit": ["lint-fix"] },
  "files": ["configs/codex/config.toml"],
  "lists": { "npmGlobals": ["example-cli@1.0.0"] }
}
```

A prerequisite of a scoped tool that the scope does not name, such as node for codex, is never installed or updated: present at any version it satisfies the tool, and missing it is a blocked `out-of-scope` action naming the tool that needs it, with that tool blocked behind it.

A scope that is missing, is not JSON, names nothing or fails the schema exits 2 naming its path. So does one naming a tool agenv does not know (the same message `--select` gives), a tool the profile does not pin, a path that is not a `files` or `dirs` entry, a list load does not restore, an item the profile's list lacks on this platform, or a set that is no `skillLinks` source's checkout.

## What a scope never restores

Under a scope none of these is planned, whatever the profile holds, and a scope that names one exits 2 before anything is planned, naming each with its reason: any `secrets/` path, `held` records, `signingKeys`, the ignored store (`ignored/`, `ignoredSync`), `backups/`, rollback copies under the state root, desktop launchers, `keepRunning` tasks, `skillLinks.tasks` and retired-plugin removals. `--scope` with `--include-secrets` exits 2.

## Copies, not links

A scoped machine keeps its skills after the checkouts are deleted, so each skill is copied, never linked. A real folder at the target holding the same files is satisfied and plans nothing. Anything else there, a skill-link junction included, is replaced: the copy is written from the files the plan read into `<home>/.agents/skill-copy-staging.local/`, checked against the plan's folder sha256, and renamed into place. The folder it replaces moves to `rollback/<runId>/` under the state root; a link is removed and what it pointed at, left as it was, is recorded. A `.git` entry is never copied.

A set whose checkout is not here plans a blocked `checkout-missing` action per skill, a skill not found under it `skill-missing`, two folders of that name `skill-ambiguous`, and a skill holding a link `skill-unreadable`. The rest of the scope still runs, and the run exits 5 as it does for any blocked action.

## Plan, digest and receipt

The preview lists only the scope's actions and prints the digest, and `--approve <digest>` applies exactly that plan. The plan holds the scope's name and the sha256 of its file's bytes, so an unscoped digest never applies a scoped plan, nor the reverse, nor one scope's digest another's; a refused approval exits 3 with the current command, whose `--scope <name>` the next line repeats. Without `--scope` a load plans what it planned before, to the digest.

The result and its `--json` carry `scope`: `name`, `file`, `sha256` and one receipt per skill with `set`, `name`, `commit` (the checkout's HEAD), `files`, `bytes`, `sha256` and `status` (`planned`, `blocked` or `satisfied` in a preview, the action's result after `--approve`). The folder sha256 is taken over the lines `<sha256 of the file>  <relative posix path>`, each ending in a newline, sorted in byte order. With GNU coreutils (Linux, or Git Bash on Windows, whose `sha256sum` marks binary mode with `*`), this reproduces it inside the copied folder for file names without a backslash or a newline:

```sh
find . -type f ! -path './.git/*' -print0 | xargs -0 sha256sum | sed -E 's|^([0-9a-f]{64}) [ *]\./|\1  |' | LC_ALL=C sort | sha256sum
```

Each copy's journal intent names `dir` (the target folder) where a file write's names `file`, with `before` (`null`, `link` or the replaced folder's sha256), `after`, `copy` (the rollback folder) and `link` (what a replaced link pointed at).

The browser screen (`agenv ui`) loads whole profiles only; a scope is a command-line option today.
