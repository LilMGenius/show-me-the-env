# show-me-the-env

### `agenv` sets up a published AI work environment on your own computer

Pick a coding-agent environment its creator published, read how far each tool in it has been verified on your platform, and approve the exact list of changes before your computer gets them.

| Step | Command | What it answers |
| --- | --- | --- |
| 1. Choose | `agenv catalog` | Who made each environment, what work it is for, whether it fits your platform, each tool's version and support state, and the permissions it asks for. Changes nothing. |
| 2. Preview | `agenv adopt --profile <id>` | Each install, update and setting this computer would get, what is blocked and why, and the digest that names this exact plan. Changes nothing. |
| 3. Approve | `agenv adopt --profile <id> --approve <digest>` | Applies that plan. If the plan has changed since the preview, nothing is written and you get a new digest. |
| 4. Keep current | `agenv follow --profile <id>` | Whether your `agenv` carries a newer revision than the one you adopted and what differs. By default an update waits for your approval. |

The catalog ships one environment so far, for Windows x64. Coverage varies by tool and platform, so see [what has been verified](references/support.md) first. The [Quickstart](#quickstart) walks through the steps and says where this environment stops short today.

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

`catalog` lists the environments. A line ending in `not for this platform` is one its creator did not make for your computer. After each tool's version comes its support state on your platform, and `asks for` names the permissions, where `elevate` means a step may need administrator rights. The first `adopt` prints the plan and exits 3 because it waits for you.

```sh
agenv catalog
agenv adopt --profile lilmgenius-agent-setup
agenv adopt --profile lilmgenius-agent-setup --approve <digest>
agenv follow --profile lilmgenius-agent-setup
```

Read the plan before you approve it, and back up any settings it would change. A line marked `blocked` does not run, and it says why. There is no rollback command. Replace `<digest>` with the one this preview printed, since an old digest cannot approve a changed plan.

`follow` compares the revision you adopted with the one your `agenv` carries, so update `agenv` before asking for news. It shows what an update adds, drops or asks for. Add `--keep <resource>` to keep one setting yours, or `--stop` to stop following.

`lilmgenius-agent-setup` cannot be followed yet. Its `hook-repair` line is always blocked, because hook repair ships inside `agenv`, so the approved run applies the other lines it can, exits 5 and does not record the adoption. `follow` therefore answers that the environment is not adopted here. Run the `adopt` preview again to see what is still missing.

### Back up and restore your own setup

A profile is a folder you keep in Git: its `manifest.json` names what to save, the saved settings sit under `configs/`, and `--data-root` points a command at it. In PowerShell, substitute an absolute profile path for `~/my-env`.

#### On the source machine

Start on a machine with Codex settings. `doctor --gaps` lists tool IDs; `init --select codex` checks prerequisites without writing a profile. `init --data-root <folder>` creates `manifest.json` immediately if you do not already have a profile. Skip that line if you are using an existing profile folder. Selecting `codex` includes known settings such as `~/.codex/config.toml`.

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

With an explicit data root, `agenv save` updates the profile without committing or pushing it. For this transfer, use Git on both machines. Review and commit the profile files, push them to a private repository you control, then clone that repository on the destination. Pass the path of that clone to `--data-root`, not the path of the application checkout. The [save skill](skills/save/SKILL.md#steps) has a separate Git commit and push step; ask for a local-only save to skip it.

#### On the destination machine

Install `agenv` on this machine first. The commands below assume you cloned the profile to `~/my-env`. A restore can replace existing settings and there is no rollback command. If `load` exits 3, review the preview and back up any settings you need before approving with the digest from this preview. If there are no changes, skip approval. An old digest cannot approve a changed plan. Check that `~/.codex/config.toml` has the settings you expected; `ui` opens the same comparison in your browser, as the picture below shows it.

```sh
agenv load --data-root ~/my-env
agenv load --data-root ~/my-env --approve <digest>
agenv ui --data-root ~/my-env
```

![The agenv browser screen on an invented profile: Load from profile chosen, three files to apply, three scopes beside Whole profile with one refused, the Load plan with its digest, and the Approve button under the last row](references/window.jpg)

[Capture record](references/readme-runs.md#window): `agenv ui` as it first opens, on an invented example profile and machine name. The ledger lists what a load would change on this machine, and its one Approve button, named with the first eight characters of the plan's digest, comes after the last row. The capture took 2,684 milliseconds; this is not a startup benchmark.

## agenv or Git by hand?

Both routes moved the same synthetic Codex setting from one disposable user home into another, empty one. Git by hand needs no agenv install; agenv gives you a plan tied to the proposed changes before it writes the setting. [Run record](references/readme-runs.md#one-setting-two-homes).

| Route | What the run produced | Wall time |
| --- | --- | ---: |
| agenv | A save preview, a restore preview and the destination settings file after approval. | 2,169 milliseconds |
| Git and a file copy | The same destination settings file; the copy writes directly, so checking the destination first is a separate step. | 420 milliseconds |

The times describe one run, not a performance ranking. It did not measure tool installation, broad configuration coverage or operator time.

## Commands

`agenv --help` lists flags and exit codes. The [run record](references/readme-runs.md) shows an example restore and the browser screen.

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
| `tags` | List the profile repository's commit tags, tag the commits a push brought (its push workflow runs this), tag a chosen commit, or delete the tags beyond the kept number. |
| `ignored` | Keep or restore ignored notes and evidence; see [the ignored-file guide](docs/IGNORED.md). |
| `ui` | Open one local screen in your browser: the differences between this machine and the profile, a save or a load of them behind one approval, and sections for this machine, tags and runs, followed profiles, upkeep and machines; the [picture above](references/readme-runs.md#window) is this screen. |
| `desktop` | Open the same screen in the installed native window, if available. |
| `machine` | Set up or inspect a computer you own as a runner; see [the machine guide](docs/MACHINES.md). `machine transfer` packs, checks and restores files and session history offline; see [offline transfer](references/offline-transfer.md). |
| `run` | Run a job at a Git revision on another machine, or keep the [model routes](docs/MACHINES.md#the-model-routes) runner sessions use. |
| `queue` | Moved out of `agenv`; the command only prints where it went. |
| `hooks` | Inspect or repair Windows hooks for the supported hosts. |
| `contribute` | Draft and review a report about a tool agenv could not install, configure or detect. |

## Skills

A skill lets your coding agent drive `agenv` from a plain-language request. The `agenv` plugin namespaces these skills as `agenv:*` where the host supports namespacing.

| Skill | What it does |
| --- | --- |
| [`agenv:agenv`](skills/agenv/SKILL.md) | Start here if you are unsure which step comes next. |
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
- `load --scope <name>` restores only the tools, skills, files and list items the profile's `scopes/<name>.json` names, copies those skills instead of linking them, and never restores secrets, signing keys, launchers or tasks. On Linux and macOS its node, npm tools and npm globals are agenv's own copies at their pins, installed beside any copy the machine already has, which stays as it was. A skill set named `npm:<package>` copies the skills an npm global of the scope ships. See [scoped load](docs/SCOPES.md) (`node --test test/load-scope.test.mjs test/load-scope-own.test.mjs test/scope-npm-skills.test.mjs`).
- `secrets/` entries are left out unless you opt in with `--include-secrets`; a save stops rather than writing detected secret material into ordinary settings (`node scripts/qa.mjs --case save` and `node scripts/qa.mjs --case leak-canary`).
- `load --tool-archive <tool>=<file>` installs a tool's planned download from a file you bring, for a machine that cannot reach the download host, only when the file's sha256 equals the digest agenv already carries for that download; the plan and its approval digest stay the same (`node --test test/tool-archive.test.mjs`). Its `uv:<name>=<wheel>` and `skills:<source>=<archive>` forms install a uv tool or a skill package from a file you bring instead, a uv tool also from a `.zip` or `.tar.gz` of wheels with no package index, and the plan's digest binds that file's sha256 (`node --test test/uv-sources.test.mjs test/uv-extras.test.mjs test/skill-archives.test.mjs`).
- A contribution draft stays local until `--send <id> --approve <preview>` names its exact preview (`node scripts/qa.mjs --case journey-contribution-preview`).
- The UI listens only on 127.0.0.1 and requires a per-launch secret, which the page removes from the address and keeps for its own tab, so a reload keeps the session and starting `agenv ui` again ends it. Requests from other origins are refused, and an approval sends only the digest the screen showed, so a plan that changed since writes nothing (`node scripts/qa.mjs --case desktop-ui`, `node --test test/ui-session.test.mjs`).
- Without a root flag or `AGENV_DATA_ROOT`, `save` uses the [default snapshot repository](docs/CONTRACT.md#snapshot-boundary) (`~/.agenv` by default). An approved save there can commit and push; `save --create` can create the private repository even before a save preview exists.
- A save puts no tag on that commit. The profile repository's push workflow tags every commit, whoever made it, as `v<YY>.<MMDD>.<HHMMSS>`, and keeps only the newest 30 such tags, here and on the remote, unless the profile sets another number ([profile tags](docs/TAGS.md), `node --test test/profile-tags.test.mjs`).
- Not every command has a digest: `init --data-root` writes a new manifest, and the write modes of `ignored`, `machine`, `run` and `hooks` act without digest approval. Check the linked guides and use the read-only command or mode first where available.

## Plugin hooks on Windows

The `agenv@show-me-the-env` plugin carries the hook repair. It repairs Windows-incompatible Claude Code and Codex plugin hooks at session start. Install into your host, then reload plugins or start a new session.

```bash
claude plugin marketplace add LilMGenius/show-me-the-env && claude plugin install agenv@show-me-the-env
codex plugin marketplace add LilMGenius/show-me-the-env && codex plugin add agenv@show-me-the-env
```

For a one-off inspection without the plugin, run `npx --yes --package show-me-the-env agenv hooks status`. If you want to apply the repairs, change `status` to `patch`; it acts immediately, without a digest. [The hook repair guide](docs/HOOKS.md) covers repairs, the watcher and moving from the earlier standalone plugin; `agenv load` removes that plugin's cache from a machine that still has it.

## Supported programs

These counts describe what the profile can capture, not which platform operations have been tested. For example, the [Codex settings run](references/readme-runs.md#one-setting-two-homes) restored one file; check the separate [per-platform evidence](references/support.md) before relying on detection or installation.

✅ Full: settings and lists are saved, restored and checked against the machine. 🟡 Partial: some of the program's state is saved. 👀 Detected: found on the maintainer's reference machine, nothing saved yet. 🗓️ Planned: not on the reference machine or not built yet. A blank cell is zero. Each category links to its rows in [the support matrix](docs/SUPPORT-MATRIX.md).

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
| [Tooling](docs/SUPPORT-MATRIX.md#tooling) | 2 | 4 | 5 | 13 |
| [Cloud CLI](docs/SUPPORT-MATRIX.md#cloud-cli) |  | 1 |  | 10 |
| [Secret manager](docs/SUPPORT-MATRIX.md#secret-manager) |  |  |  | 2 |
| [API and database client](docs/SUPPORT-MATRIX.md#api-and-database-client) |  |  |  | 7 |
| [Browser](docs/SUPPORT-MATRIX.md#browser) |  |  | 4 | 6 |
| [Collaboration](docs/SUPPORT-MATRIX.md#collaboration) |  | 2 | 1 | 2 |
| [Desktop utility](docs/SUPPORT-MATRIX.md#desktop-utility) |  |  | 2 | 5 |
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
- On Windows the native binary's first launch unpacks its payload and is slower than later launches, as [references/architecture.md](references/architecture.md) measures.
- `load` installs a missing tool only at the version the profile pins. `init --select` pins a tool that is not installed at the version its adapter (the module that knows that tool) names; where the adapter names none, `init` says so and `load` reports that install as unsupported (exit 5) until the profile's `manifest.json` names a version.
- The catalog ships one environment, `lilmgenius-agent-setup`, for Windows x64, and approving it ends with exit 5 and no recorded adoption, as [the Quickstart](#adopt-a-published-environment) explains.
- When you follow a catalog profile, conflict detection covers only the tool settings that profile sets.

## Source of truth

- [manifest.json](manifest.json): the product manifest, its profile layout and the tools `agenv` knows
- [support.json](support.json): every program and its support level, rendered into [docs/SUPPORT-MATRIX.md](docs/SUPPORT-MATRIX.md) and the table above
- [references/support.md](references/support.md): verified, experimental and unsupported cells per adapter and platform
- [references/install.md](references/install.md): every way to get `agenv`
- [references/readme-runs.md](references/readme-runs.md): the runs behind this page's picture and its comparison with Git
- [docs/CONTRACT.md](docs/CONTRACT.md): the restore, snapshot and verification procedure
- [docs/ROADMAP.md](docs/ROADMAP.md): restore levels, coverage, milestones and how adoption is counted
- [docs/PRODUCT.md](docs/PRODUCT.md): who the product serves first and the rules its actions, profiles and contributions keep
- [docs/UI-GAPS.md](docs/UI-GAPS.md): what the browser screen lacks against the CLI
- [CONTRIBUTING.md](CONTRIBUTING.md): how to bring a change, from a fork to `main`
- [SECURITY.md](SECURITY.md): how to report a security problem without publishing it
- [AGENTS.md](AGENTS.md): the working rules for agents and the checks behind this page

## Author and license

Created by [LilMGenius](https://github.com/LilMGenius). [MIT](LICENSE).

Status: 0.x and still changing. Install the published build from npm as `show-me-the-env`; the platform table above says what has been verified.
