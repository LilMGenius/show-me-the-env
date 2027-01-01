# What the browser screen lacks

Every agenv feature is meant to be operable from the browser screen (`agenv ui`, and the same screen in `agenv desktop`) as well as from the CLI. This list is the gap: each command and flag `agenv --help` prints (`bin/agenv.mjs`), with the subcommands each command's own usage names, against the screen in [`ui/src/`](../ui/src/) and the routes in [`src/ui/server.mjs`](../src/ui/server.mjs). Yes means the screen does what the CLI does; partly means it does part of it, or the value is fixed when `agenv ui` starts and cannot be changed on the screen; no means only the CLI does it, even where the screen shows the command line that does. The [roadmap](./ROADMAP.md#work) carries the work that closes it.

The screen is one page. Its first view is the ledger of what differs between this machine and the profile, in the direction chosen (Load from profile, which it opens on, or Save to profile), with the plan's one approval after the ledger's last line and the plan sheet beside it holding the digest and the plan's details. Five sections open from it with one click: This machine, Profile tags and runs, Following profiles, Upkeep and Machines. Of 119 rows, 17 are yes, 9 partly and 93 no (46 commands and subcommands, 73 flags).

When a command or flag is added to the help or a screen or route is added, its row changes in the same commit.

## Commands

| Command or flag | What it does | In the browser screen | Screen or route |
| --- | --- | --- | --- |
| `init` | Lists the prerequisites this machine lacks, or starts a profile in `--data-root` | partly | Upkeep, Programs agenv relies on (`GET /api/recommendations`) lists what is missing; starting a profile has no screen |
| `save` | Previews this machine against the profile; `--approve` writes it, and into the snapshot repository also commits and pushes | yes | The ledger, Save to profile, and the approval after its last line (`GET /api/save/preview`, `POST /api/save/apply`) |
| `load` | Previews what this machine lacks from the profile; `--approve` applies it | yes | The ledger, Load from profile, and the approval after its last line (`GET /api/load/plan`, `POST /api/load/apply`) |
| `load --scope <name>` | Restores only what a named scope in the profile lists | yes | The ledger, Load from profile, Scope: the profile's scopes, each checked as `--scope` checks it, beside Whole profile, one at a time (`GET /api/load/scopes`, `GET /api/load/plan?scope=<name>`, `POST /api/load/apply` with the scope) |
| `load --pick <item>` | Applies only the named changes and what they depend on | no | none |
| `load --defer <item>` | Leaves the named changes, and what waits for them, for a later load | no | none |
| `lists add` | Adds an item to `npmGlobals`, `pathEntries`, `skillPackages` or `codexPlugins.marketplace`, or starts keeping a list save fills, after a preview of the changed manifest lines and its digest | no | none |
| `lists remove` | Takes an item out of one of those lists, or stops keeping a list save fills, after a preview and its digest | no | none |
| `secret set` | Asks a person for a password in a window of its own, checks it where it can and keeps it in the account's store on this computer | no | none |
| `secret list` | Prints the name and saved time of each secret kept here | no | none |
| `secret check` | Says whether a kept secret opens here and, for the signing key, whether it signs | no | none |
| `secret run` | Starts a command with a kept secret on its standard input | no | none |
| `secret remove` | Deletes a kept secret after a preview and its digest | no | none |
| `secret unlock` | Opens the commit signing key in gpg-agent | no | none |
| `secret install-unlock` | Runs `secret unlock` at each sign-in | no | none |
| `tags` (`tags list`) | Lists the profile repository's `v<YY>.<MMDD>.<HHMMSS>` tags with commit, date and place, the kept number and zone, what prune deletes, what the next sync tags, renames and deletes, and the old-shape tags | partly | Profile tags and runs (`GET /api/tags`) lists the tags, what prune deletes and what the next sync tags, renames and deletes; each tag's date and the old-shape tags are CLI only |
| `tags sync` | Tags every commit the profile's HEAD reaches that no tag reaches yet and keeps the newest `snapshotTags.keep`, here and on `origin`, after a preview and its digest; the profile repository's push workflow runs it | no | none |
| `tags create` | Tags a chosen profile commit with the second it was made (the next free second when another commit holds that name), after a preview and its digest | partly | Profile tags and runs previews and approves a tag for the profile's HEAD (`GET /api/tags/create/plan`, `POST /api/tags/create/apply`); another commit needs `--commit` in a terminal |
| `tags prune` | Deletes the profile tags beyond `snapshotTags.keep`, here and on `origin`, after a preview and its digest | yes | Profile tags and runs (`GET /api/tags/prune/plan`, `POST /api/tags/prune/apply`) |
| `doctor` | Reports tools, orphaned installers, commit signing and pending saves; changes nothing | yes | This machine (`GET /api/status`), and the line under the ledger's title |
| `catalog` | Lists the creator profiles agenv ships, with what each installs and asks for | yes | Following profiles (`GET /api/catalog`) |
| `adopt` | Previews adopting a catalog profile; `--approve` applies it | yes | Following profiles, Review adopting (`GET /api/adopt/plan`, `POST /api/adopt/apply`) |
| `follow` | Checks an adopted profile for a newer revision, applies it, sets its policy or stops following | yes | Following profiles (`POST /api/follow/check`, `POST /api/follow/apply`, `POST /api/follow/settings`) |
| `contribute` | Drafts a redacted issue or pull request from a finding; sends or withdraws a draft | partly | Upkeep, Contribution drafts (`GET /api/contributions`, `POST /api/contribute/send`, `POST /api/contribute/withdraw`) lists drafts, sends an issue and withdraws; writing a draft and sending a pull request are CLI only |
| `ui` | Opens the screen in the default browser, on 127.0.0.1 only | yes | it starts the screen |
| `desktop` | Opens the same screen in agenv's own window | yes | the same screen |
| `run` | Runs a command at a commit on another machine, in a free lane there, and keeps a receipt | no | none; Machines shows its command line |
| `ignored` | Keeps ignored ledgers, evidence and notes in the private profile, or puts them back | no | none; Upkeep shows its command lines |
| `machine bootstrap` | Writes the setup script another computer runs to accept this one's key | no | none; Machines shows its command line |
| `machine serve` | Hands that script over on this network for a limited time | no | none; Machines shows its command line |
| `machine detach` | Undoes what bootstrap set up on this computer | no | none; Machines says to run it from a terminal |
| `machine lanes` | Measures how many jobs a machine carries at once | no | none; Machines shows its command line |
| `machine specs` | Reads a computer's hardware and system facts | no | none; Machines shows its command line |
| `machine browser-skill` | Installs and checks BrowserSkill on a machine | no | none; Machines shows its command line |
| `machine register` | Keeps a computer's row in the register of machines | no | none; Machines shows its command line |
| `machine skills pack` | Packs and signs a skill folder as a bundle | no | none; Machines shows its command line |
| `machine skills install` | Installs a signed skill bundle after checking its signer | no | none; Machines shows its command line |
| `machine transfer copy` | Copies whole folders to another drive and compares each copied file after approval | no | none |
| `machine transfer move` | Copies them, compares each file and removes the matched source files after approval | no | none |
| `machine transfer pack` | Copies selected personal folders to a new offline transfer | no | none |
| `machine transfer verify` | Checks a transfer against its receipt | no | none |
| `machine transfer restore` | Previews missing items and copies them after approval | no | none |
| `hooks status` | Reports the Windows plugin hooks and changes nothing | no | none; Upkeep shows its command line |
| `hooks patch` | Repairs the hooks that are not healthy and proves the result | no | none; Upkeep shows its command line |
| `hooks heal` | Repairs silently, as the plugin's own hooks do | no | none |
| `hooks install-watch` | Registers the logon task that repairs hooks when a plugin changes | no | none |

## Flags

| Command or flag | What it does | In the browser screen | Screen or route |
| --- | --- | --- | --- |
| `--data-root <dir>` | The profile checkout | partly | chosen when `agenv ui` starts and shown in the header (`GET /api/session`), with whether it is the snapshot repository; the screen cannot pick another |
| `--state-root <dir>` | Where agenv keeps this machine's journal and rollback copies | partly | chosen when `agenv ui` starts and shown in the header; Profile tags and runs reads its journal (`GET /api/journal`) |
| `--approve <digest>` | Applies the exact preview or plan the previous run printed | yes | the approval after the ledger's last line and every confirm under Profile tags and runs, Following profiles and Upkeep send the digest they showed (`POST /api/save/apply`, `/api/load/apply`, `/api/tags/create/apply`, `/api/tags/prune/apply`, `/api/adopt/apply`, `/api/follow/apply`, `/api/contribute/send`) |
| `--jobs <1-16>` | How many independent changes load runs at once | partly | chosen when `agenv ui` starts; a load approved on the screen uses it |
| `--select <ids>` | Tools init and save record in the profile | no | none |
| `--role <roles>` (init) | Suggests a tool per role for this platform | no | none; Upkeep asks init with no role |
| `--gaps` | Makes doctor inspect every known tool, not only the profile's | no | none; This machine shows its command line |
| `--profile <id>` | The catalog profile adopt and follow act on | yes | Following profiles: each profile's own row |
| `--policy <p>` | Follow policy: review or compatible-auto | yes | Following profiles: the policy control (`POST /api/follow/settings`) |
| `--keep <resource>` | Keeps one resource yours across follow updates | no | none |
| `--stop` | Stops following a profile | yes | Following profiles: Stop following (`POST /api/follow/settings`) |
| `--adapter` | contribute: the adapter the finding is about | no | none |
| `--os` | contribute: the platform of the finding | no | none |
| `--operation` | contribute: the operation that failed or is missing | no | none |
| `--kind` | contribute: issue or pull request | no | none |
| `--receipt` | contribute: the receipt that is the evidence | no | none |
| `--summary` | contribute: one line on what happened | no | none |
| `--revision` | contribute: the agenv revision it happened on | no | none |
| `--send <id>` | contribute: sends a draft with `--approve` | partly | Upkeep sends an issue (`POST /api/contribute/send`); a pull request draft shows the CLI command |
| `--withdraw <id>` | contribute: withdraws a draft | yes | Upkeep (`POST /api/contribute/withdraw`) |
| `--head <branch>` | contribute: the branch a pull request is opened from | no | none |
| `--readiness` | Makes doctor ask the agent CLIs for sign-in and sandbox state | no | none |
| `--no-open` | ui: prints the address instead of opening the browser | no | none; a launch option of `agenv ui` |
| `--host` (run) | run: the ssh host, or local | no | none |
| `--runner-root` | run: the folder on that machine holding its copies and lanes | no | none |
| `--lanes` | run: how many lanes the machine has | no | none |
| `--commit` (run) | run: the commit to run at | no | none |
| `--holder` | run: the name the lane is held under | no | none |
| `--install` | run: the install steps before the command | no | none |
| `--no-install` | run: skips the install step | no | none |
| `--timeout` | run: minutes before the command is stopped | no | none |
| `--wait` | run: minutes to wait for a free lane | no | none |
| `--system-temp` | run: uses the system temp folder | no | none |
| `--show` | run: shows the lanes of a machine | no | none |
| `--routes` | run: keeps the relays and runner tunnels the fleet settings name, until stopped | no | none |
| `--fleet` | run: the fleet settings file `--routes` reads | no | none |
| `--key-file` | machine: the public key to accept | no | none |
| `--also-allow` | machine: another network allowed to connect | no | none |
| `--rule-name` | machine: the firewall rule name | no | none |
| `--minutes` | machine serve: how long the script is served | no | none |
| `--once` | machine serve: stops after one fetch | no | none |
| `--bind` | machine serve: the address to listen on | no | none |
| `--subnet` | machine serve: the network allowed to fetch | no | none |
| `--port` | machine serve: the port to listen on | no | none |
| `--root` | Selects repository folders for ignored, home-relative folders for transfer pack or any folders for transfer copy and move | no | none |
| `--out` | Selects the existing destination for transfer restore, or names the file `machine bootstrap` writes | no | none |
| `--class` | ignored: the classes of files to keep | no | none |
| `--classes` | ignored: a classes file of the person's own | no | none |
| `--restore` | ignored: puts kept copies back | no | none |
| `--settled-before` | ignored: the time a file must have last changed by | no | none |
| `--host` (machine) | machine specs, register, lanes and browser-skill: the computer to reach | no | none |
| `--id` | machine register: the row's name | no | none |
| `--place` | machine register: where the computer is | no | none |
| `--role` (machine register) | machine register: what the computer does | no | none |
| `--reach` | machine register: how it is reached | no | none |
| `--state` | machine register: its state | no | none |
| `--register` | machine register: the register file | no | none |
| `--sha` | ignored --archive --restore: the SHA-256 the original file had | no | none |
| `--print` | machine browser-skill: shows the steps without running them | no | none |
| `--create` | save: makes the snapshot repository when it is missing | no | none; the ledger shows save's refusal in its own words when there is none |
| `--commit <rev>` (tags create) | tags create: the profile commit to tag | no | none |
| `--include-secrets` | save and load: includes `secrets/` entries | partly | chosen when `agenv ui` starts and shown in the header |
| `--preserve-list <key>` | Save adds discovered entries to the named list without dropping existing entries | no | none |
| `--caller <program>` | secret set: the program the window says is asking | no | none |
| `--what <whose password>` | secret set: whose password the window asks for | no | none |
| `--why <reason>` | secret set: why the window says it is needed | no | none |
| `--stdin` | secret set: takes the value from standard input instead of a window | no | none |
| `--input-json <json>` | secret run: the JSON the program reads, with the value where a string holds `{secret}` | no | none |
| `--recover-login` | Load binds sign-in checks and browser review to the approved plan | no | none |
| `--tool-archive <tool>=<file>` | load: takes a tool's planned download from a file whose sha256 is the one agenv carries, and with `uv:<name>=` or `skills:<source>=` a uv tool's wheel or a skill package's folders, whose sha256 the plan binds | no | none |
| `--json` | Prints one JSON object instead of text | yes | every `/api/` route answers JSON, and Plan details shows the engine's answer |
| `-h`, `--help` | Shows the help | no | none |
| `--version` | Prints the agenv version | yes | the header shows it beside the name |
