# Profile lists

A profile manifest's lists name what a load installs or sets one item at a time: npm and uv packages, PATH folders, skill sources, plugins, extensions. [`src/profiles/lists.mjs`](../src/profiles/lists.mjs) holds one reader and one installer per list, and its `COVERAGE` says for every top-level section what save and load do with it. This page owns who writes each list, the `agenv lists` command, what an approval covers, how each package list spells its items, the Windows settings, the repositories skills come from, the plugins load never installs, the items their makers replaced, which of two declarations installs a program, what a tool's pin means, and how load adds a Codex plugin from a marketplace; the [contract](CONTRACT.md#snapshot-boundary) points here.

## Who writes a list

| Lists | Written by | How an item joins or leaves |
| --- | --- | --- |
| Each `packageLists.<manager>`, `ghExtensions`, `vscodeExtensions`, `windowsSettings`, `skillLinks.repositories`, the plugin, MCP, connector and Chrome extension lists | `agenv save` | Save reads the list from the program or file that owns it and writes it whole, once the manifest names the list. |
| `npmGlobals`, `pathEntries`, `skillPackages`, `codexPlugins.marketplace`, `keepSuperseded` | the person, through `agenv lists` | Save never adds to them. It re-pins an `npmGlobals` item to the version npm reports and drops one npm no longer lists; the others it leaves as written. |

## agenv lists

`agenv lists add <key> <item>` and `agenv lists remove <key> <item>` change one item of a list the person writes. For a list save fills they take no item and start or stop keeping the whole list, since save reads a list only once the manifest names it. [`src/profiles/list-edits.mjs`](../src/profiles/list-edits.mjs) owns the rules and [`test/lists-command.test.mjs`](../test/lists-command.test.mjs) checks them.

When machines share a profile but install different packages, `agenv save --preserve-list packageLists.wingetPackages` adds the saving machine's packages to the existing list. The flag can be repeated for other captured lists. The approved command carries the same flags and leaves every unselected list under its usual save rules.

A list counts as empty only when the program that owns it says so. When the read fails, load blocks the list with the program's reason, and save keeps the profile's list and names it as `list <key> left as it is: <reason>`, in the preview and again once the save is done. For winget an export counts only when the command succeeded. A package the export leaves out is missing only when `winget list` exits `0x8A150014` (nothing found), and any other failure blocks that package. A global Git configuration that is not there is empty, and one Git cannot open or parse blocks the `git` list.

- The preview prints each line of `manifest.json` the change takes out (`- <line number> <text>`) and writes (`+ ...`), and a digest; `--approve <digest>` writes only that change and commits nothing. A new item takes the indentation of the list's last item and the file's line ends, one added to an empty list opens it onto lines of its own, and taking out the only item closes the list as `[]`, so an add and the remove after it give back the same bytes. Every other byte stays as it was.
- The digest binds the manifest's bytes, so after any change to the file, or with a digest printed for another change, `--approve` exits 3 and writes nothing.
- `npmGlobals` takes `<name>@<x.y.z>`, the exact version load installs, since a name alone never reads back as installed; remove takes the item or the package name. A package a pinned tool installs stays in that pin and is refused.
- `pathEntries` takes a folder from a home token (`{HOME}/go/bin`) or an absolute path every machine shares. A relative path, or one under this machine's home, exits 2; the second names its `{HOME}` spelling. Slashes and a trailing separator do not make a second entry.
- `skillPackages` takes a source address and stores `{ "source": <address> }`; two spellings of one repository (a `.git` suffix, letter case) are one source.
- `codexPlugins.marketplace` takes `<plugin>@<marketplace>`, as `codex plugin add` takes it, and a profile without that list gets it inside its `codexPlugins` section.
- `keepSuperseded` takes `<list>:<item>` without a version, the item load should install although [its maker replaced it](#superseded-items).
- It exits 2 for an item the list already holds (add) or lacks (remove), an item for a list save fills, any other key with what keeps it (`tools` is `agenv save --select`), and a data root that is not a profile: no `manifest.json`, one that fails the profile schema, or agenv's own product manifest.

## What an approval covers

A preview names a list entry by its item, which for some lists leaves out what the entry runs or sets: a `keepRunning` command and the program its bare name finds here, an `env` value, a marketplace's address, the `skillInstall` arguments, the folder a `{CHECKOUT:<repository>}` stands for. The plan holds a digest of those values, so an approval given before one of them changed exits 3 and applies nothing. Load reads them again just before it applies the entry, and an entry that changed in between ends as a `conflict`. Load prints neither the values nor a command's arguments, since either may hold a secret ([`test/load-approval.test.mjs`](../test/load-approval.test.mjs)).

## Package list spellings

`packageLists.rustupComponents` holds one item per toolchain and component, `<toolchain> <component>`, as `stable-x86_64-pc-windows-msvc rust-analyzer`. Save reads every component of every toolchain `rustup toolchain list` names, with `rustup component list --installed --toolchain <toolchain>`, so it also keeps the ones a toolchain install brings, and a load adds those where a machine's rustup profile installs fewer. The toolchain's own target is cut from each name, so the item names the component as `rustup component add` takes it; a cross target's component, such as `rust-std-wasm32-unknown-unknown`, keeps its target. A toolchain `rustup toolchain link` added has no components and is passed over. Load runs `rustup component add --toolchain <toolchain> <component>` for each one missing, after that toolchain's install when the same load installs it ([`test/rustup-components.test.mjs`](../test/rustup-components.test.mjs)).

`packageLists.goTools` holds one item per binary `go install` put in `GOBIN`, or in the `bin` folder of the first `GOPATH` entry, as `<package path>@<module version>` (`golang.org/x/tools/gopls@v0.16.2`). Save reads that folder with `go version -m`, which reports only Go binaries. The package path is the main package's, since a module's own path names no command when the command sits below it (`github.com/golangci/golangci-lint/cmd/golangci-lint@v1.61.0`), and the version is its module's. A binary built from a local checkout reports `(devel)`, which `go install` cannot fetch, and is left out with a `list packageLists.goTools:` line. Load runs `go install <package path>@<version>` for each one missing or at another version ([`test/go-tools.test.mjs`](../test/go-tools.test.mjs)). That folder reaches a new terminal only through PATH, so a profile that keeps go tools keeps it in `pathEntries` too (`agenv lists add pathEntries '{HOME}/go/bin'`). `maintain.ps1 -Scope Packages` installs each again at `@latest`, and the next save pins what it installed.

`agenv save` keeps the source of each uv tool installed from git or a URL, read from uv's receipt (`<uv tool dir>/<name>/uv-receipt.toml`), as `<name> from=<source> python=X.Y`; a tool from PyPI keeps `<name> python=X.Y`, so an unchanged machine saves an unchanged profile. The extras the receipt's own requirement names join the first word as `<name>[a,b]`, each normalized as PEP 685 does (lowercase, every run of `-`, `_` and `.` one `-`), sorted and joined with commas; a tool installed without extras saves as before. The receipt's other requirements, what `--with` added, are not saved, so a load installs the tool without them. A receipt save cannot read keeps the tool's earlier spelling, and one naming a path on this machine keeps its extras without that path, each with a `list packageLists.uvTools:` line saying so.

## Windows settings

`windowsSettings` holds the names of the Windows settings below that are on. Start it with `agenv lists add windowsSettings`, which takes no item, and approve the preview. Every later save fills it from this machine. Until the profile names the list, a save reads none of these settings and changes nothing. When machines that share a profile hold different settings, `agenv save --preserve-list windowsSettings` keeps the names already there.

| Name | What load turns on | When it reads as on |
| --- | --- | --- |
| `Microsoft-Windows-Subsystem-Linux`, `VirtualMachinePlatform`, `Microsoft-Hyper-V-All`, `Containers-DisposableClientVM` (Windows Sandbox), `Containers` | The Windows optional feature of that name and the features it needs | `Win32_OptionalFeature` gives it `InstallState` 1 |
| `hypervisor-at-boot` | `bcdedit /set hypervisorlaunchtype auto` | The options Windows started with (`SystemStartOptions`) say `HYPERVISORLAUNCHTYPE=AUTO` and `Win32_ComputerSystem.HypervisorPresent` is true |
| `long-paths` | `LongPathsEnabled` = 1 under `HKLM\SYSTEM\CurrentControlSet\Control\FileSystem` | The value is 1 |
| `winget-tar` | `installBehavior.archiveExtractionMethod` = `tar` in the current user's winget `settings.json`, with every other key and comment kept | The key is `tar` |

Reading them needs no administrator rights. When one of the readings cannot be made, save leaves the whole list with `list windowsSettings left as it is: <reason>`, and load reports the list as unreadable with that reason.

Load plans each missing setting as its own change, so `--pick "windowsSettings long-paths"` and `--defer "windowsSettings hypervisor-at-boot"` work as for any list. The first one that needs administrator rights starts one elevated process with every such setting this load approved ([`src/platform/windows-settings.ps1`](../src/platform/windows-settings.ps1)), so the list shows one administrator prompt at most. `winget-tar` needs none. An approval given with another account is refused. A declined prompt fails those settings for this load, and the next load offers them again. When a load is cancelled while the elevated process runs, settings already handed to it can still be turned on, and the next preview shows which are.

Load never restarts Windows. Its last line names the settings that take effect after a restart. Each of them is kept under the registry key `HKLM\SOFTWARE\agenv-restart-pending`, which lives in memory only, so Windows drops it when it restarts. While a setting is named there, load plans no change for it, save keeps it, and load's list line says `waiting for a restart`. Load does not call the machine matching until that restart ([what a load says](LOAD-RESULT.md)). A program started before `long-paths` was turned on may not see it.

A setting this machine cannot take is no change, so no plan holds it. The machine does not match the profile while the list names it: load reports it under `check.unsupported` and exits 5. The list line says `not possible here` with the reason:

- The Windows edition does not have the feature, or Windows reports the feature as absent.
- No hypervisor is running and virtualization is turned off in the firmware. This holds back `VirtualMachinePlatform`, `Microsoft-Hyper-V-All`, `Containers-DisposableClientVM` and `hypervisor-at-boot`.
- The shell property `System.Volume.BitLockerProtection` of the system drive is anything but 2 (off). This holds back `hypervisor-at-boot` alone. Some machines answer 0, which has no documented meaning and counts as unreadable.
- winget has no settings folder for this user, which holds back `winget-tar`.

The WSL package belongs to the `wsl` pin under `tools`. An approved load installs a missing WSL with `wsl --install --no-distribution` and updates one older than the pin with `wsl --update`. Each runs in an elevated process of its own, so it can show a prompt beside the list's. Neither command takes a version, so the pin is the version to reach and a newer WSL meets it. agenv installs no distribution, never runs `wsl --shutdown` and never removes WSL ([`test/wsl.test.mjs`](../test/wsl.test.mjs)).

On macOS and Linux the list does nothing and a save keeps it as written. Developer Mode is not part of it.

[`test/windows-settings.test.mjs`](../test/windows-settings.test.mjs) checks these rules against a stand-in for Windows. The readings were also run on one Windows 11 Pro machine, build 26200, where every setting was already on. These points are unconfirmed:

- No load has turned these settings on through a real administrator prompt yet.
- Whether a shutdown with Fast Startup clears the pending restarts. Use Restart.
- What `wsl.exe` exits with when it needs a restart, so the version WSL reports afterwards decides whether the step worked. Whether `wsl --update` stops running distributions is also unconfirmed. Save work in them first.
- How BitLocker reacts to the boot change, which is why load makes it only when BitLocker reads as off.
- The winget settings location, `%LOCALAPPDATA%\Packages\Microsoft.DesktopAppInstaller_8wekyb3d8bbwe\LocalState\settings.json`, is the one found on that machine and was not checked against winget's documentation.

## Skill repositories

`skillLinks.repositories` records, as `<owner>/<name>`, the GitHub repositories whose skills [discovery](SKILL-LINKS.md#sources) links on the machine a save runs on. Start it with `agenv lists add skillLinks.repositories`, which takes no item, and approve the preview. Every later save fills it from this machine. Until the profile names the list, a save changes nothing. When machines that share a profile link different repositories, `agenv save --preserve-list skillLinks.repositories` keeps the names already there.

Save leaves the list as it was, with `list skillLinks.repositories left as it is: <reason>`, when discovery could not decide what this machine links. That is a repository GitHub would not describe, a root that cannot be read, no root on this machine, several checkouts of one repository with none chosen, or a missing git.

Load plans one change for each recorded repository with no checkout under any root on this machine, whatever that checkout's folder is called. A deployment that serves the repository counts as one. The change clones `https://github.com/<owner>/<name>.git` with `git clone` into `<root>/<name>` and links the repository's skills in the same load. The root is the first of `skillLinks.discover.roots` that is on this machine, or the first this machine can make when none is. The list line names it. `--pick "skillLinks.repositories <owner>/<name>"` and `--defer` work per repository, and a scoped load clones only a repository its scope names under `lists`.

- A folder that is already at `<root>/<name>` is never overwritten or moved. The change is blocked and names the folder.
- A repository this machine's GitHub sign-in cannot reach is a step for a person. It names the repository, `gh auth login` and `gh auth setup-git`. GitHub gives the same answer for a repository that was renamed or deleted. Git opens no prompt or sign-in window for any of this.
- Any other failed read, such as no connection, is reported with git's own message.
- A repository `skillLinks.exclude` names, or whose owner `discover.owners` lacks, is left out, and the list line says so.
- A clone whose skills discovery does not link, such as an archived repository, stays and the result says why.

[`test/skill-repositories.test.mjs`](../test/skill-repositories.test.mjs) checks these rules with real git against repositories in a temporary folder. No load has cloned from GitHub onto another machine yet.

## Chrome extensions

Set `chromeExtensions.account` in a private profile to select the same Chrome account on save and load even if the profile display name changes. It matches the signed-in email address without regard to case. An explicit account must match exactly one profile, and the address is omitted from plan output. With no account specified, save reads the profile named by `chromeExtensions.profile`. Load prefers the same name and can use one signed-in profile when that name is absent. Duplicate matches, no eligible profile and missing preferences leave the list unread. Extensions match by store ID and missing extensions have store links in the plan.

## One program, one install

A profile can name one program twice, as a pinned entry of `tools` and as a winget package that save read from the machine. Each [adapter](../adapters/) declares the packages that are its program (`packages`) and the ones that bring it inside a larger one (`suppliedBy`), and [`src/package-owners.mjs`](../src/package-owners.mjs) settles which declaration installs it:

| On the new machine | What load does |
| --- | --- |
| The program is already here, from any installer | The missing winget package is left out after `left out:`, with the tool that is the same program. |
| agenv can install the pinned version | The tool installs it, and the package is left out. |
| agenv cannot install the pinned version, or only a person can | winget installs the package, and the tool is not planned. |
| The package brings the program with more (`Git.Git` with gpg, the `lidge-jun.OpenCodex` app with `ocx`) | winget installs the package, and the tool is not planned. The tool's settings follow in the next load. |
| Another tool of the same load waits for the program | Both stay, since packages are installed after every tool. |

An edition made to run beside the program, such as `Microsoft.VisualStudioCode.Insiders` or `OpenJS.NodeJS.22`, is not declared and is installed as listed. Save keeps the package in its list either way, because the next machine may need it. A pinned tool's npm package stays out of `npmGlobals` altogether ([`test/package-owners.test.mjs`](../test/package-owners.test.mjs)).

## What a pin means

A pin under `tools` is the version load installs where the program is missing, and the lowest version it accepts where the program is here. A newer copy meets the pin, whichever installer keeps it current, and load never plans a step to a lower version. An older copy is updated when the installer that owns it is the one agenv's route uses. Otherwise the change is blocked and names that installer.

Save moves each pin forward to the version this machine has and never back. The version comes from the program itself, or from its package record or files for an app agenv does not start. Load and save look programs up on the PATH a new terminal gets, so a shell opened before an install does not hide it.

## Superseded items

A package, extension or app its maker replaced is not put on a new machine. Load leaves it out, and the list line shows it after `left out:` with the maker's words or the successor and the command that keeps it. Save still records it, since this machine has it, and prints the same line as a warning. An item already installed is left alone. Load does not install the successor unless the profile lists it.

[`src/superseded.mjs`](../src/superseded.mjs) is the one place that knows, and it asks whoever already publishes the answer:

| Lists | Who says it was replaced |
| --- | --- |
| `npmGlobals`, `packageLists.bunGlobals`, `packageLists.pnpmGlobals` | The `deprecated` message on the package's `latest` release in the npm registry. The message is free text, so load leaves the package out whether or not it names a successor. A package the public registry does not hold is not checked. |
| `vscodeExtensions` | The extension control file VS Code reads, when it names a replacement extension or the VS Code settings that do its work. An extension marked deprecated with neither is installed. |
| `packageLists.wingetPackages` | A table in that file, since a winget manifest has no field for it. An entry needs the maker's own page saying the product was replaced. |

Two products a maker still ships side by side are not superseded. `Google.Antigravity` and `Google.AntigravityIDE` are such a pair: Google's [download page](https://antigravity.google/download/) offered both on 2026-12-31, and its [changelog](https://antigravity.google/docs/changelog/) shows an IDE release of 2026-12-04. To keep only one, uninstall the other and save.

To install a superseded item anyway, run `agenv lists add keepSuperseded <list>:<item>`, such as `vscodeExtensions:example.old-theme`. When the registry cannot be asked, load installs the item and the list line says it was not checked ([`test/superseded.test.mjs`](../test/superseded.test.mjs)).

## Retired plugins

Hook repair shipped as two other plugins before `agenv@show-me-the-env` carried it. [`src/hooks/retired.mjs`](../src/hooks/retired.mjs) holds their ids. A profile saved then can still name them, and load installs neither. The list line shows each one after `left out:` with the plugin that replaced it, and load writes Claude Code's `settings.json` and Codex's `config.toml` without the entries that would turn it on. A marketplace is left out with its plugin only when no other plugin of the profile comes from it.

When a host here still has one, load plans its removal. The host's own uninstall command runs first. The change is done only when the host's registry no longer names the plugin and its version folders are gone from the plugin cache. If the registry still names it, the change fails with the host's reason and the files stay. The marketplace `show-me-the-env` stays, since the current plugin is in it. A folder the hook watcher restored for an open session does not count as an install ([`test/retired-plugins.test.mjs`](../test/retired-plugins.test.mjs)).

## Codex plugins from a marketplace

To opt into [CodexClaw](https://github.com/lidge-jun/codexclaw), run `agenv lists add codexPlugins.marketplace codexclaw@codexclaw` and approve the preview. When the profile omits that marketplace's address, load uses `https://github.com/lidge-jun/codexclaw`. A registered runner keeps its own Codex configuration and skips marketplace installs on an ordinary load. To install just CodexClaw there, save `{"lists":{"codexPlugins.marketplace":["codexclaw@codexclaw"]}}` in the profile's `scopes/claw.json`, preview `agenv load --scope claw --json` and approve that plan. Codex adds the marketplace and plugin to its local configuration. The profile's configuration file and other marketplace plugins stay out of this scope.

After installation, restart Codex and review the hook approval prompts. Load checks that Codex reports both the plugin and its `codexclaw` MCP server enabled. A disabled plugin or missing server needs review in Codex. Load leaves hook trust and disabled settings alone. Check `codex plugin list --marketplace codexclaw --json` and `codex mcp list --json` for registration. A server can show `not started` before first use. Call a CodexClaw tool in a new session to verify it responds.

Both plugin lists use the installed IDs in `codex plugin list --json`. If Codex rejects its catalog or the listing is incomplete, save leaves the affected inventory intact and load reports the unreadable list. A failed remote lookup can still leave a usable local listing. Check sign-in and [Codex drift recovery](MAINTENANCE.md#codex-drift-recovery), then repeat the preview. An empty remote listing while signed out cannot clear the saved list.

`codexPlugins.marketplace` holds Codex plugins as `<plugin>@<marketplace>`, each from a Git or local marketplace whose address the profile gives in `codexPlugins.marketplaces` as a local path, `owner/repo` or a Git URL, the sources `codex plugin marketplace add` takes. `codexPlugins.enabled` returns only with `config.toml`, which a [scoped load](SCOPES.md) writes only when its scope names it, so this list is what puts a plugin on a machine that takes no `config.toml`.

Load reads the plugins `codex plugin list --json` reports installed and plans each item missing from them. Its action reads the marketplaces Codex has from the `[marketplaces.<name>]` tables of the `config.toml` in `CODEX_HOME`, runs `codex plugin marketplace add <address>` when the item's marketplace is not among them, and then runs `codex plugin add <plugin>@<marketplace>`. The marketplace follows its default branch unless the address names a ref (`owner/repo@ref`). A plugin agenv's own hooks shipped as before is never installed ([retired plugins](#retired-plugins)). Outside the CodexClaw default, an item whose marketplace has no such address in the profile, because the marketplace is missing there or holds a value such as `bundled`, is a step for a person that names the marketplace ([`test/codex-marketplace-plugins.test.mjs`](../test/codex-marketplace-plugins.test.mjs)).
