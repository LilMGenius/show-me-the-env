# show-me-the-env

### `agenv` sets up a published AI work environment on your own computer

Adopt a published AI work environment and keep it current, and back up your own, from a plan you approve first. You see how far each tool has been verified on your platform before you decide.

| Step | Command | What it answers |
| --- | --- | --- |
| 1. Choose | `agenv catalog` | Who made each environment and for what work, whether it fits your platform, how far each tool is verified, and the permissions it asks for. Changes nothing. |
| 2. Preview | `agenv adopt --profile <id>` | Each install, update and setting this computer would get, what is blocked and why, and the plan's digest. Changes nothing. |
| 3. Approve | `agenv adopt --profile <id> --approve <digest>` | Applies that plan. A plan that changed since the preview writes nothing and prints a new digest. |
| 4. Keep current | `agenv follow --profile <id>` | Whether your `agenv` carries a newer revision than the one you adopted and what differs. By default an update waits for your approval. |

The catalog ships one environment so far, for Windows x64. Coverage varies by tool and platform, so see [what has been verified](references/support.md) first.

`agenv` can also [back up a setup of your own to a Git profile and restore it on another computer](#back-up-and-restore-your-own-setup).

## Install

- Try the CLI once (Node 22 or newer): `npx --yes --package show-me-the-env agenv catalog`. It lists the published environments and does not change your setup; npm may download the package to its cache.
- Keep the CLI on your PATH (Node 22 or newer): `npm install -g show-me-the-env --allow-scripts=show-me-the-env`. The flag lets npm 12 run the package's install script, which brings the copies agenv's scheduled tasks run to the new release.
- Add the standalone skills to the agents the skills installer detects (Node and npm; Bash or PowerShell): `npx -y skills@latest add LilMGenius/show-me-the-env --global --agent '*' --skill '*' -y`.
- Install the skills and Windows hook repair together: see [Plugin hooks on Windows](#plugin-hooks-on-windows). npm is the public download; a native build needs a separate release-candidate folder. See [all install routes](references/install.md) for native and source prerequisites.
- Ask an agent with terminal access to set it up with `https://github.com/LilMGenius/show-me-the-env`. For a chat that can fetch files, give it `https://raw.githubusercontent.com/LilMGenius/show-me-the-env/main/llms.txt`; otherwise paste or attach the [full text](llms-full.txt). A text-only chat can guide you through the steps, not inspect or change the machine.

## Quickstart

Read the [safe defaults](#safe-defaults) before changing a machine or profile. Run these lines one at a time in Bash (Git Bash on Windows). With the one-off npm route, use `npx --yes --package show-me-the-env agenv` in place of `agenv`.

### Adopt a published environment

A line ending in `not for this platform` is an environment its creator did not make for your computer. If none of the environments fits, you can still back up your own setup below. After each tool's version comes its support state on your platform. In `asks for`, `elevate` means a step may need administrator rights and `service` that a background task is registered. For an environment that fits, the first `adopt` prints the plan and exits 3 because it waits for you.

```sh
agenv catalog
agenv adopt --profile lilmgenius-agent-setup
agenv adopt --profile lilmgenius-agent-setup --approve <digest>
agenv follow --profile lilmgenius-agent-setup
```

Back up any settings the plan would change before you approve it, since there is no rollback command. A line marked `blocked` does not run, and it says why. Replace `<digest>` with the one this preview printed.

`follow` compares the revision you adopted with the one your `agenv` carries, so update `agenv` first. Add `--keep <resource>` to keep one setting yours, or `--stop` to stop following.

The adoption is recorded only when every line lands. If one is blocked or fails, the run exits nonzero, what already changed stays, and `follow` answers that the environment is not adopted. Settle the reason it gives and run the preview again.

### Back up and restore your own setup

A profile is a folder you keep in Git: its `manifest.json` names what to save, the saved settings sit under `configs/`, and `--data-root` points a command at it. In PowerShell, substitute an absolute profile path for `~/my-env`.

#### On the source machine

Start on a machine with Codex settings. `doctor --gaps` lists tool IDs, and `init --select codex` checks prerequisites without writing a profile. `init --data-root <folder>` creates `manifest.json` at once, so skip that line if you already have a profile folder. Selecting `codex` includes known settings such as `~/.codex/config.toml`.

```sh
agenv doctor --gaps
agenv init --select codex
agenv init --data-root ~/my-env --select codex
agenv save --data-root ~/my-env
```

If the save exits 3 with a preview, review it and paste the approval command it printed, or substitute its digest, the hash that names that exact preview, for `<digest>`. If it reports no changes, skip approval.

```sh
agenv save --data-root ~/my-env --approve <digest>
```

#### Transfer the profile

With `--data-root`, `agenv save` updates the profile and never commits or pushes it. Review and commit the profile files, push them to a private repository you control, and clone that repository on the destination. Pass the path of that clone to `--data-root`, not the path of the application checkout. The [save skill](skills/save/SKILL.md#steps) commits and pushes unless you ask for a local-only save.

#### On the destination machine

Install `agenv` here first. These lines assume you cloned the profile to `~/my-env`. A restore can replace existing settings, so if `load` exits 3, review the preview and back up what you need before you approve this preview's digest. If there are no changes, skip approval. Check that `~/.codex/config.toml` has the settings you expected; `ui` opens the same comparison in your browser, as the picture below shows it.

```sh
agenv load --data-root ~/my-env
agenv load --data-root ~/my-env --approve <digest>
agenv ui --data-root ~/my-env
```

![The agenv browser screen on an invented profile: Load from profile chosen, three files to apply, three scopes beside Whole profile with one refused, the Load plan with its digest, and the Approve button under the last row](references/window.jpg)

[Capture record](references/readme-runs.md#window): `agenv ui` as it first opens, on an invented profile and machine name. The one Approve button, named with the first eight characters of the plan's digest, comes after the last row. The capture took 2,684 milliseconds; this is not a startup benchmark.

## agenv or Git by hand?

Both routes moved the same synthetic Codex setting from one disposable user home into an empty one. Git needs no agenv install; agenv shows a plan tied to the changes before it writes. [Run record](references/readme-runs.md#one-setting-two-homes).

| Route | What the run produced | Wall time |
| --- | --- | ---: |
| agenv | A save preview, a restore preview and the destination settings file after approval. | 2,169 milliseconds |
| Git and a file copy | The same destination settings file; the copy writes directly, so checking the destination first is a separate step. | 420 milliseconds |

The times are one run, not a ranking. Tool installation, wider configuration and operator time were not measured.

## Commands

`agenv --help` lists flags and exit codes.

| Command | What it does |
| --- | --- |
| `catalog` | List the published environments, what each installs, its support state here and the permissions it asks for. |
| `adopt` | Preview a published environment on this computer, then apply the plan you approve. |
| `follow` | Check an adopted environment for a newer revision, set how updates arrive, keep a setting yours or stop following. |
| `doctor` | Report installed tools and other prerequisites or problems. |
| `init` | Report prerequisites or start a profile with selected tools. |
| `save` | Preview and save selected parts of this machine into a profile. |
| `load` | Preview profile changes, then restore settings and install missing pinned tools after approval. |
| `update` | Audit installed tools, then update them with `--apply`; see [the maintenance guide](docs/UPDATES.md). |
| `lists` | Preview and add or remove an npm package, PATH folder or skill source the profile keeps, or start keeping a package list that save fills; see [profile lists](docs/LISTS.md). |
| `secret` | Keep a password automation needs, typed once in a window and locked to this computer and account, and hand it to a program on standard input; see [the secrets guide](docs/SECRETS.md). |
| `tags` | List the profile repository's commit tags, tag commits, or delete the tags beyond the kept number; see [profile tags](docs/TAGS.md). |
| `ignored` | Keep or restore ignored notes and evidence; see [the ignored-file guide](docs/IGNORED.md). |
| `ui` | Open one local screen in your browser with the differences between this machine and the profile, a save or a load behind one approval, tags, followed profiles, upkeep and machines, as [pictured above](references/readme-runs.md#window). |
| `desktop` | Open the same screen in the installed native window, if available. |
| `machine` | Set up or inspect a computer you own as a runner; see [the machine guide](docs/MACHINES.md). `machine transfer` packs, checks and restores files and session history offline; see [offline transfer](references/offline-transfer.md). |
| `run` | Run a job at a Git revision on another machine, or keep the [model routes](docs/MACHINES.md#the-model-routes) runner sessions use. |
| `hooks` | Inspect or repair Windows hooks for the supported hosts. |
| `contribute` | Draft and review a report about a tool agenv could not install, configure or detect. |

## Skills

A skill lets your coding agent drive `agenv` from a plain-language request. The `agenv` plugin namespaces these skills as `agenv:*` where the host supports namespacing.

| Skill | What it does |
| --- | --- |
| [`agenv:agenv`](skills/agenv/SKILL.md) | Start here if you are unsure which step comes next. |
| [`agenv:adopt`](skills/adopt/SKILL.md) | Choose, adopt and follow a published environment. |
| [`agenv:init`](skills/init/SKILL.md) | Start a profile or find gaps in this machine's setup. |
| [`agenv:save`](skills/save/SKILL.md) | Preview and save this machine's environment. |
| [`agenv:load`](skills/load/SKILL.md) | Preview and restore an existing profile. |
| [`agenv:update`](skills/update/SKILL.md) | Audit and update installed tools through profile maintenance. |
| [`agenv:backup`](skills/backup/SKILL.md) | Copy or move whole folders to another drive, or verify an offline backup of files and selected session history. |
| [`agenv:restore`](skills/restore/SKILL.md) | Bring whole folders back from another drive, or restore verified files and session history into their destination layout. |
| [`agenv:attach`](skills/attach/SKILL.md) | Attach a spare computer to take jobs, without restoring a profile to it. |
| [`agenv:patch`](skills/patch/SKILL.md) | Diagnose and repair [Windows plugin hooks](#plugin-hooks-on-windows). |
| [`agenv:contribute`](skills/contribute/SKILL.md) | Triage a product gap and draft an issue or pull request for review. |

## Safe defaults

- `save`, `load` and `adopt` preview proposed changes before applying them with `--approve`. Any installs that `load` would run are part of its plan. Keep `follow` on its default review policy unless you want compatible updates applied automatically (`node scripts/qa.mjs --case journey-denied-consent`).
- `load --pick <item>` applies only the changes you name and what they depend on, and `load --defer <item>` leaves the ones you name for a later load. The preview shows both parts.
- `load --scope <name>` restores only what the profile's `scopes/<name>.json` names, and never secrets, signing keys, launchers or tasks; see [scoped load](docs/SCOPES.md) (`node --test test/load-scope.test.mjs test/load-scope-own.test.mjs test/scope-npm-skills.test.mjs`).
- `secrets/` entries are left out unless you opt in with `--include-secrets`; a save stops rather than writing detected secret material into ordinary settings (`node scripts/qa.mjs --case save` and `node scripts/qa.mjs --case leak-canary`).
- `load --tool-archive <tool>=<file>` installs from a file you bring, for a machine that cannot reach the download host, only when its sha256 is the one agenv carries or the approved plan names; see [tool archives](docs/TOOL-ARCHIVE.md) (`node --test test/tool-archive.test.mjs test/uv-sources.test.mjs test/uv-extras.test.mjs test/skill-archives.test.mjs`).
- A contribution draft stays local until `--send <id> --approve <preview>` names its exact preview (`node scripts/qa.mjs --case journey-contribution-preview`).
- The UI listens only on 127.0.0.1, needs a secret made at each launch and refuses other origins. An approval sends only the digest the screen showed, so a plan that changed since writes nothing (`node scripts/qa.mjs --case desktop-ui`, `node --test test/ui-session.test.mjs`).
- Without a root flag or `AGENV_DATA_ROOT`, `save` uses the [default snapshot repository](docs/CONTRACT.md#snapshot-boundary) (`~/.agenv` by default). An approved save there can commit and push; `save --create` can create the private repository even before a save preview exists.
- A save puts no tag on that commit. The profile repository's push workflow tags every commit and keeps the newest 30 tags unless the profile sets another number ([profile tags](docs/TAGS.md), `node --test test/profile-tags-sync.test.mjs`).
- Not every command has a digest: `init --data-root` writes a new manifest, and the write modes of `ignored`, `machine`, `run` and `hooks` act without digest approval. Check the linked guides and use the read-only command or mode first where available.

## Plugin hooks on Windows

The `agenv@show-me-the-env` plugin carries the hook repair. It repairs Windows-incompatible Claude Code and Codex plugin hooks at session start. Install into your host, then reload plugins or start a new session.

```bash
claude plugin marketplace add LilMGenius/show-me-the-env && claude plugin install agenv@show-me-the-env
codex plugin marketplace add LilMGenius/show-me-the-env && codex plugin add agenv@show-me-the-env
```

For a one-off inspection without the plugin, run `npx --yes --package show-me-the-env agenv hooks status`. If you want to apply the repairs, change `status` to `patch`; it acts immediately, without a digest. [The hook repair guide](docs/HOOKS.md) covers repairs, the watcher and moving from the earlier standalone plugin; `agenv load` removes that plugin's cache from a machine that still has it.

## Supported programs

These counts say what a profile can capture. Whether an operation was tested on your platform is in the [per-platform evidence](references/support.md).

✅ Full: settings and lists are saved, restored and checked against the machine. 🟡 Partial: some of the state is saved. 👀 Detected: found, nothing saved yet. 🗓️ Planned: not built yet. A blank cell is zero, and each category links to its rows in [the support matrix](docs/SUPPORT-MATRIX.md).

<!-- support-summary:start -->

| Category | ✅ Full | 🟡 Partial | 👀 Detected | 🗓️ Planned |
| --- | ---: | ---: | ---: | ---: |
| [Agent CLI](docs/SUPPORT-MATRIX.md#agent-cli) | 2 | 7 | 2 | 8 |
| [AI desktop app](docs/SUPPORT-MATRIX.md#ai-desktop-app) | 1 |  | 1 | 5 |
| [Proxy](docs/SUPPORT-MATRIX.md#proxy) | 2 |  |  | 1 |
| [Local model runner](docs/SUPPORT-MATRIX.md#local-model-runner) |  |  |  | 9 |
| [Editor agent extension](docs/SUPPORT-MATRIX.md#editor-agent-extension) | 2 |  |  | 5 |
| [IDE](docs/SUPPORT-MATRIX.md#ide) | 1 | 1 | 2 | 8 |
| [Agent workspace](docs/SUPPORT-MATRIX.md#agent-workspace) |  |  |  | 2 |
| [Editor](docs/SUPPORT-MATRIX.md#editor) |  |  | 3 | 5 |
| [Terminal](docs/SUPPORT-MATRIX.md#terminal) | 1 |  |  | 10 |
| [Shell and prompt](docs/SUPPORT-MATRIX.md#shell-and-prompt) | 1 |  |  | 7 |
| [Runtime and package manager](docs/SUPPORT-MATRIX.md#runtime-and-package-manager) | 5 | 1 | 6 | 10 |
| [Tooling](docs/SUPPORT-MATRIX.md#tooling) | 2 | 4 | 6 | 13 |
| [Cloud CLI](docs/SUPPORT-MATRIX.md#cloud-cli) |  | 1 |  | 10 |
| [Secret manager](docs/SUPPORT-MATRIX.md#secret-manager) |  |  |  | 2 |
| [API and database client](docs/SUPPORT-MATRIX.md#api-and-database-client) |  |  |  | 7 |
| [Browser](docs/SUPPORT-MATRIX.md#browser) |  |  | 4 | 6 |
| [Collaboration](docs/SUPPORT-MATRIX.md#collaboration) |  | 2 | 1 | 2 |
| [Desktop utility](docs/SUPPORT-MATRIX.md#desktop-utility) |  |  | 1 | 5 |
| [Creative tool](docs/SUPPORT-MATRIX.md#creative-tool) |  | 1 | 2 | 2 |
| [Game engine](docs/SUPPORT-MATRIX.md#game-engine) |  |  | 5 | 1 |

<!-- support-summary:end -->

| Platform | State |
| --- | --- |
| Windows 11 x64 | verified on a fresh virtual machine restored from its base snapshot (Windows 11 Enterprise evaluation, build 26300) |
| Linux x64 | verified on a fresh virtual machine restored from its base snapshot (Ubuntu 24.04.5 LTS); the native binary needs the `libatomic1` package first |
| macOS | unverified: macOS may only be virtualized on Apple hardware under Apple's license, and the validation lab is Hyper-V on a Windows host, so no macOS virtual machine exists to verify on |

Verified means init, save, load, an update, a repeated load, a refused approval, a conflict while following a catalog profile and a contribution preview each passed on both virtual machines from the installed release candidate, with no Node, Git or checkout there.

## Limitations

- Most tool cells are unverified or experimental; [references/support.md](references/support.md) lists them per tool, operation and platform.
- The browser screen does part of what the CLI does; [the gap list](docs/UI-GAPS.md) has a row for each command and flag, with what the screen does for it today.
- `load` installs a missing tool only at the version the profile pins. Where `init --select` finds none to pin it says so, and `load` reports that install as unsupported (exit 5) until the profile's `manifest.json` names one.
- The adoption of the shipped environment is proven with stand-in installers (`node scripts/qa.mjs --case journey-adopt-published`). No clean machine has run it with the real ones yet.
- When you follow a catalog profile, conflict detection covers only the tool settings that profile sets.

## Source of truth

- [manifest.json](manifest.json): the product manifest, its profile layout and the tools `agenv` knows
- [support.json](support.json): every program and its support level, rendered into [docs/SUPPORT-MATRIX.md](docs/SUPPORT-MATRIX.md) and the table above
- [references/support.md](references/support.md): verified, experimental and unsupported cells per adapter and platform
- [references/install.md](references/install.md): every way to get `agenv`
- [docs/CONTRACT.md](docs/CONTRACT.md): the restore, snapshot and verification procedure
- [docs/ROADMAP.md](docs/ROADMAP.md): restore levels, coverage, milestones and how adoption is counted
- [docs/PRODUCT.md](docs/PRODUCT.md): who the product serves first and the rules its actions, profiles and contributions keep
- [CONTRIBUTING.md](CONTRIBUTING.md): how to bring a change, from a fork to `main`
- [SECURITY.md](SECURITY.md): how to report a security problem without publishing it
- [AGENTS.md](AGENTS.md): the working rules for agents and the checks behind this page

## Author and license

Created by [LilMGenius](https://github.com/LilMGenius). [MIT](LICENSE).

Status: 0.x and still changing. Install the published build from npm as `show-me-the-env`; the platform table above says what has been verified.
