# What the browser screen lacks

Every agenv feature is meant to be operable from the browser screen (`agenv ui`, and the same screens in `agenv desktop`) as well as from the CLI. This list is the gap: each command and flag `agenv --help` prints (`bin/agenv.mjs`), with the subcommands each command's own usage names, against the screens in [`ui/src/app.jsx`](../ui/src/app.jsx) and the routes in [`src/ui/server.mjs`](../src/ui/server.mjs). Yes means a screen does what the CLI does; partly means a screen does part of it, or the value is fixed when `agenv ui` starts and cannot be changed on the screen; no means only the CLI does it. The [roadmap](./ROADMAP.md#work) carries the work that closes it.

The screens are This machine, Recommended, Save, Load, Profiles, Contributions and History. Of 102 rows, 14 are yes, 7 partly and 81 no (31 commands and subcommands, 71 flags).

When a command or flag is added to the help or a screen or route is added, its row changes in the same commit.

## Commands

| Command or flag | What it does | In the browser screen | Screen or route |
| --- | --- | --- | --- |
| `init` | Lists the prerequisites this machine lacks, or starts a profile in `--data-root` | partly | Recommended (`GET /api/recommendations`) lists what is missing; starting a profile has no screen |
| `save` | Previews this machine against the profile; `--approve` writes it, and into the snapshot repository also commits, pushes and tags | yes | Save (`GET /api/save/preview`, `POST /api/save/apply`) |
| `load` | Previews what this machine lacks from the profile; `--approve` applies it | yes | Load (`GET /api/load/plan`, `POST /api/load/apply`) |
| `load --scope <name>` | Restores only what a named scope in the profile lists (being built in a parallel change) | no | none |
| `tags` (`tags list`) | Lists the profile repository's `YYYYMMDD-HHMMSS` tags with commit, date and place, the kept number and zone, and what retention deletes next | no | none |
| `tags create` | Tags a chosen profile commit with the second it was made, after a preview and its digest | no | none |
| `tags prune` | Deletes the profile tags beyond `snapshotTags.keep`, here and on `origin`, after a preview and its digest | no | none |
| `doctor` | Reports tools, orphaned installers, commit signing and pending saves; changes nothing | yes | This machine (`GET /api/status`) |
| `catalog` | Lists the creator profiles agenv ships, with what each installs and asks for | yes | Profiles (`GET /api/catalog`) |
| `adopt` | Previews adopting a catalog profile; `--approve` applies it | yes | Profiles, Review adopting (`GET /api/adopt/plan`, `POST /api/adopt/apply`) |
| `follow` | Checks an adopted profile for a newer revision, applies it, sets its policy or stops following | yes | Profiles (`POST /api/follow/check`, `POST /api/follow/apply`, `POST /api/follow/settings`) |
| `contribute` | Drafts a redacted issue or pull request from a finding; sends or withdraws a draft | partly | Contributions (`GET /api/contributions`, `POST /api/contribute/send`, `POST /api/contribute/withdraw`) lists drafts, sends an issue and withdraws; writing a draft and sending a pull request are CLI only |
| `ui` | Opens the screen in the default browser, on 127.0.0.1 only | yes | it starts the screen |
| `desktop` | Opens the same screens in agenv's own window | yes | the same screens |
| `run` | Runs a command at a commit on another machine, in a free lane there, and keeps a receipt | no | none |
| `queue` | Prints where the queue moved (the machinekit skill) | no | none |
| `ignored` | Keeps ignored ledgers, evidence and notes in the private profile, or puts them back | no | none |
| `machine bootstrap` | Writes the setup script another computer runs to accept this one's key | no | none |
| `machine serve` | Hands that script over on this network for a limited time | no | none |
| `machine detach` | Undoes what bootstrap set up on this computer | no | none |
| `machine lanes` | Measures how many jobs a machine carries at once | no | none |
| `machine specs` | Reads a computer's hardware and system facts | no | none |
| `machine browser-skill` | Installs and checks BrowserSkill on a machine | no | none |
| `machine fetch` | Brings a write session's branch home at the commit it reported | no | none |
| `machine register` | Keeps a computer's row in the register of machines | no | none |
| `machine skills pack` | Packs and signs a skill folder as a bundle | no | none |
| `machine skills install` | Installs a signed skill bundle after checking its signer | no | none |
| `hooks status` | Reports the Windows plugin hooks and changes nothing | no | none |
| `hooks patch` | Repairs the hooks that are not healthy and proves the result | no | none |
| `hooks heal` | Repairs silently, as the plugin's own hooks do | no | none |
| `hooks install-watch` | Registers the logon task that repairs hooks when a plugin changes | no | none |

## Flags

| Command or flag | What it does | In the browser screen | Screen or route |
| --- | --- | --- | --- |
| `--data-root <dir>` | The profile checkout | partly | chosen when `agenv ui` starts and shown in the header; the screen cannot pick another |
| `--state-root <dir>` | Where agenv keeps this machine's journal and rollback copies | partly | chosen when `agenv ui` starts; History reads that journal (`GET /api/journal`) |
| `--approve <digest>` | Applies the exact preview or plan the previous run printed | yes | every confirm button sends the digest it showed (`POST /api/save/apply`, `/api/load/apply`, `/api/adopt/apply`, `/api/follow/apply`, `/api/contribute/send`) |
| `--jobs <1-16>` | How many independent changes load runs at once | partly | chosen when `agenv ui` starts; Load uses it |
| `--select <ids>` | Tools init and save record in the profile | no | none |
| `--role <roles>` (init) | Suggests a tool per role for this platform | no | none; Recommended asks init with no role |
| `--gaps` | Makes doctor inspect every known tool, not only the profile's | no | none |
| `--profile <id>` | The catalog profile adopt and follow act on | yes | Profiles: each profile's own section |
| `--policy <p>` | Follow policy: review or compatible-auto | yes | Profiles: the policy button (`POST /api/follow/settings`) |
| `--keep <resource>` | Keeps one resource yours across follow updates | no | none |
| `--stop` | Stops following a profile | yes | Profiles: Stop following (`POST /api/follow/settings`) |
| `--adapter` | contribute: the adapter the finding is about | no | none |
| `--os` | contribute: the platform of the finding | no | none |
| `--operation` | contribute: the operation that failed or is missing | no | none |
| `--kind` | contribute: issue or pull request | no | none |
| `--receipt` | contribute: the receipt that is the evidence | no | none |
| `--summary` | contribute: one line on what happened | no | none |
| `--revision` | contribute: the agenv revision it happened on | no | none |
| `--send <id>` | contribute: sends a draft with `--approve` | partly | Contributions sends an issue (`POST /api/contribute/send`); a pull request draft shows the CLI command |
| `--withdraw <id>` | contribute: withdraws a draft | yes | Contributions (`POST /api/contribute/withdraw`) |
| `--head <branch>` | contribute: the branch a pull request is opened from | no | none |
| `--readiness` | Makes doctor ask the agent CLIs for sign-in and sandbox state | no | none |
| `--no-open` | ui: prints the address instead of opening the browser | no | none; a launch option of `agenv ui` |
| `--host` (run) | run: the ssh host, or local | no | none |
| `--runner-root` | run: the folder on that machine holding its copies and lanes | no | none |
| `--lanes` | run: how many lanes the machine has | no | none |
| `--repo` | run and machine fetch: the repository | no | none |
| `--commit` (run) | run: the commit to run at | no | none |
| `--holder` | run: the name the lane is held under | no | none |
| `--install` | run: the install steps before the command | no | none |
| `--no-install` | run: skips the install step | no | none |
| `--timeout` | run: minutes before the command is stopped | no | none |
| `--wait` | run: minutes to wait for a free lane | no | none |
| `--system-temp` | run: uses the system temp folder | no | none |
| `--show` | run: shows the lanes of a machine | no | none |
| `--queue` | run: moved to the machinekit skill; prints where | no | none |
| `--session` | run: moved to the machinekit skill; prints where | no | none |
| `--sessions` | run: moved to the machinekit skill; prints where | no | none |
| `--fetch` | run: moved to the machinekit skill; prints where | no | none |
| `--routes` | run: keeps the relays and runner tunnels the fleet settings name, until stopped | no | none |
| `--fleet` | run: the fleet settings file `--routes` reads | no | none |
| `--key-file` | machine: the public key to accept, or the signing key | no | none |
| `--also-allow` | machine: another network allowed to connect | no | none |
| `--rule-name` | machine: the firewall rule name | no | none |
| `--minutes` | machine serve: how long the script is served | no | none |
| `--once` | machine serve: stops after one fetch | no | none |
| `--bind` | machine serve: the address to listen on | no | none |
| `--subnet` | machine serve: the network allowed to fetch | no | none |
| `--port` | machine serve: the port to listen on | no | none |
| `--root` | ignored: the folders holding repositories | no | none |
| `--class` | ignored: the classes of files to keep | no | none |
| `--classes` | ignored: a classes file of the person's own | no | none |
| `--restore` | ignored: puts kept copies back | no | none |
| `--settled-before` | ignored: the time a file must have last changed by | no | none |
| `--host` (machine) | machine specs, register, lanes, browser-skill and fetch: the computer to reach | no | none |
| `--id` | machine register: the row's name | no | none |
| `--place` | machine register: where the computer is | no | none |
| `--role` (machine register) | machine register: what the computer does | no | none |
| `--reach` | machine register: how it is reached | no | none |
| `--state` | machine register: its state | no | none |
| `--register` | machine register: the register file | no | none |
| `--from` | machine fetch: the write session's clone | no | none |
| `--branch` | machine fetch: its branch | no | none |
| `--sha` | machine fetch: the full commit id it reported | no | none |
| `--print` | machine browser-skill: shows the steps without running them | no | none |
| `--create` | save: makes the snapshot repository when it is missing | no | none; Save shows the refusal when there is none |
| `--commit <rev>` (tags create) | tags create: the profile commit to tag | no | none |
| `--include-secrets` | save and load: includes `secrets/` entries | partly | chosen when `agenv ui` starts and shown in the header |
| `--json` | Prints one JSON object instead of text | yes | every `/api/` route answers JSON |
| `-h`, `--help` | Shows the help | no | none |
| `--version` | Prints the agenv version | no | none |
