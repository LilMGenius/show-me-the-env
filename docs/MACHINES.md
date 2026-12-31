# Machines: attach another computer and share work with it

show-me-the-env owns three jobs for a person who has more than one computer: attach another machine so it can take work, run a repository's command on it at a given commit, and keep the receipt. A machine that takes work is a runner. This page says which form each job takes, who owns each operation, what a runner may hold and what `agenv run` answers.

## Form

Each job is weighed from the lightest rung up, and the verdict names what the rung left undone.

| Rung | What it would be | Verdict |
| --- | --- | --- |
| Nothing | Sessions work out how to reach a spare machine each time | Every session repeats the one step a person must read and paste, which is the step that fails |
| An existing tool as it is | OpenSSH on the machine, a bare repository to push to, GitLab Runner's SSH executor, a GitHub self-hosted runner | [OpenSSH Server for Windows](https://learn.microsoft.com/en-us/windows-server/administration/openssh/openssh_install_firstuse) and a bare repository are kept. [GitLab's SSH executor](https://docs.gitlab.com/runner/executors/ssh/) supports only scripts generated in Bash and is among its least supported executors. A self-hosted runner holds a registration credential, and the [OWASP cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/GitHub_Actions_Security_Cheat_Sheet.html) says the code it runs can give an attacker persistent remote access, which a machine meant to hold nothing must not allow |
| A sentence in a rule | Tell sessions to ask for a machine | Kept as the pointer to this page, which cannot do the work |
| A check | `agenv doctor` reports a machine that is unreachable or full | Reads state only, so it follows the commands below |
| A script | A command set whose steps are decided by its inputs | The form for everything below: serve, install, read, measure, run and remove are fixed steps |
| A skill | Prose for a decision | Only the judgement a command cannot make: when to attach a machine, whether it runs work or is restored as a working machine from the profile, in [skills/attach](../skills/attach/SKILL.md) |

## Commands

| Command | What it does | State |
| --- | --- | --- |
| `agenv run` | Sends the commit, runs a command in a free lane, keeps a receipt | shipped |
| `agenv run --routes` | Keeps the model relays on this machine and the tunnels that bring them to the runners, until stopped; see [The model routes](#the-model-routes) | shipped |
| `agenv run --queue` | Prints one line: the queue, the sessions it starts and the quota guard moved to the machinekit skill | moved |
| `agenv machine serve` | Serves the one-line bootstrap on the local subnet for a bounded time, to that subnet only | shipped |
| `agenv machine bootstrap` | Writes the script the new machine runs: SSH server, a firewall rule limited to the subnet, one public key | shipped |
| `agenv machine specs` and `register` | A single local or SSH reading supplies board, GPU memory, volume-to-disk mapping, physical ports including disconnected ones and the selected IPv4 and IPv6 paths. Registration keeps capabilities and route names in `hardware`. Free space and negotiated rates stay in the live reading. A nonphysical route is `other`, a missing or unreadable selection is `unknown`. Attaching grants no workload or signing role. | shipped |
| `agenv machine lanes` | Runs one command in 1, 3, 6 ... lanes at once while sampling the machine, and reports the largest count measured with every job passing | shipped |
| `agenv machine browser-skill` | Sets up the pinned BrowserSkill CLI, per-user `agenv-bsk-daemon-<hash>` task and store shortcut; checks the daemon and the extension in each configured agent Chrome profile. `--print` shows the steps and runs nothing | shipped |
| `agenv machine fetch` | Brings a write session's branch home by the full commit id it reported, into `refs/agenv/handback/<12 hex>`; checks out, merges and signs nothing, and keeps nothing when the branch has moved past that id | shipped |
| `agenv machine detach` | Stops the temporary server, removes the firewall rule it opened with --open-firewall and reads back that both are gone | shipped |
| `agenv machine transfer` | [Copy, verify and restore selected folders offline, or copy and move whole folders between drives on Windows](../references/offline-transfer.md), without a profile or a runner | shipped |

## Owners

One module owns each operation, so a second place that needs it asks the owner.

| Operation | Owner |
| --- | --- |
| What a secret looks like, by file name or by text | [src/redact.mjs](../src/redact.mjs) |
| Starting a process, with input and live output | [src/runtime.mjs](../src/runtime.mjs) |
| Finding a program on PATH | [src/adapters.mjs](../src/adapters.mjs) |
| The commit a run sends, with a snapshot of uncommitted changes | [src/machines/snapshot-commit.mjs](../src/machines/snapshot-commit.mjs) |
| How a machine is reached | [src/machines/transport.mjs](../src/machines/transport.mjs) |
| The half that runs on the machine: lanes, checkout, install, command | [src/machines/runner-job.mjs](../src/machines/runner-job.mjs) |
| BrowserSkill on a machine: the steps and their pinned values (`machineKit.browserSkill` in [manifest.json](../manifest.json)) | [src/machines/browserskill.mjs](../src/machines/browserskill.mjs) |
| Taking a write session's commits home, and reading the last line of its `STATUS.md` (`DONE`, `BLOCKED` or still open) | [src/machines/handback.mjs](../src/machines/handback.mjs) |
| Sending, streaming and the receipt | [src/machines/remote-run.mjs](../src/machines/remote-run.mjs) |
| The model relays and runner tunnels `agenv run --routes` keeps, and the settings it reads | [src/machines/routes.mjs](../src/machines/routes.mjs), [src/machines/route-settings.mjs](../src/machines/route-settings.mjs) |
| The command a person types | [src/commands/run.mjs](../src/commands/run.mjs) |

## Rules

- A runner holds no sign-in, signing key, token or secret. Its code comes from a push, its packages from public registries, and it is never restored from the profile.
- A runner may hold the ignored files its person keeps (ledgers first): `scripts/ignored-sync.mjs` sends only the files the profile's `ignored/manifest.json` lists, with that manifest ([IGNORED.md](./IGNORED.md#keeping-runners-the-same)), and nothing else of the profile reaches it.
- This repository names no address, user name, machine name, key path or network name of anyone's home or office. Those come from arguments, from discovery on the network, or from the register.
- The register is a private file on the person's own machine. This repository holds its shape, never a row.
- A run that would send a file shaped like a secret sends nothing and exits 2.

## agenv run

`agenv run --host <ssh host | local> --runner-root <folder> [--lanes n] <worktree> -- <command>` pushes the commit to `<runner-root>/<repository>.git` on the machine, takes a free lane, checks the commit out in `lanes/<repository>/L<k>`, installs with `npm ci` when the repository has a lock file, runs the command and prints one summary line. The lock files `lanes/L<k>.lock` are shared by every repository, so the lane count bounds the whole machine. `--host local` does the same in a folder on this machine.

| Exit | Meaning |
| --- | --- |
| the command's own, 0 or 1 | the command passed or failed |
| 2 | nothing was sent: a secret-shaped file, an unknown commit, an unreachable machine |
| 70 | the machine could not prepare the run |
| 75 | no lane came free in time |
| 124 | the time limit stopped the command |

### Before an unattended overnight run (Windows)

Immediately before starting the job, run this in PowerShell **on the machine that will do the work**, not on the machine submitting it. These commands read the current power source and the active plan; they do not change either.

```powershell
Get-Date -Format o
Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
[System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus
powercfg.exe /query SCHEME_CURRENT SUB_SLEEP STANDBYIDLE
```

`Online` means AC; `Offline` means battery. Under **Sleep after**, read both *current* setting indexes (AC and DC), not the minimum or maximum. Each is a hexadecimal count of idle seconds: `0x00002a30` is 10800 s; zero means no automatic sleep from this timer, not protection against a closed lid or loss of power.

Before launch, save the output in the job's private run log with its job ID, runner, power source, AC seconds and DC seconds. Hold the job if the source is battery or unknown, either index is missing, or the AC timeout could expire during the unattended window. Ask the operator for a suitable powered runner and repeat the reading there. If the job starts, keep its actual start time or run receipt beside the reading so the order can be checked.

### The receipt

One JSON file per run, in the receipts folder under the state root (`agenv --state-root` or the product default), beside a `.log` with the full output. Keys: `tool`, `started_at`, `ended_at`, `seconds`, `worktree`, `head`, `commit`, `snapshot` (null, or `{ over, paths }` when uncommitted changes were sent), `kind`, `files`, `holder`, `concurrency`, `repo`, `command`, `install`, `runner` (`host`, `machine`, `lane`, `versions`), `phases` (`snapshot_s`, `push_s`, `wait_s`, `prepare_s`, `run_s`), the test totals `tests`, `pass`, `fail`, `cancelled`, `skipped`, `todo`, `duration_ms` (read from the spec or TAP lines the test runner prints, null when the command prints neither), `exit_code`, `error` and `log`. A test fixes the key paths and value types, so a tool that reads these receipts keeps working; a key is added, never renamed.

### The register of machines

`agenv machine register` keeps one row per machine in a JSON file the person owns (by default `secrets/machines.json` in their profile folder, or the file `--register` names). The file is an object with a `machines` list; each row has `id` (the key, a short name the person chooses) and, as read from the machine, `model`, `os`, `memoryGB`, `cpu`, `memory`, `gpu`, `storage`, `display`, `network`, `host` and `source`; the person may add `place`, `role`, `reach`, `state` and any other key, and a later reading changes only the keys it reads. The `local` argument selects the current machine; the saved row uses its actual computer name so another machine can resolve that identity after a profile restore. A `role` containing the word leader marks the person's own machine, on which the queue starts no session (the machinekit queue's decisions, Leader). No serial number, user name or address is read. The file is never part of this repository.

Keep the row IDs when changing the primary machine. Update the role assignments in the same private profile revision and read back the two rows on each participating machine. Confirm a route that a new coordinator needs by running its existing `agenv machine specs --host <alias>` from that coordinator. For a local-only auxiliary, confirm its identity using `--host local` there and record which direction is reachable. Machinekit continues to own readiness and unattended dispatch.

### Setting up the other machine, step by step

1. On the other Windows computer nothing needs installing first. On this one, make a key pair for it (`ssh-keygen -t ed25519 -f <file>`) and give the public half to `agenv machine serve --key-file <file>.pub`.
2. It prints one line. On the other computer, open PowerShell as Administrator, on the same network, and paste it. That turns on the OpenSSH server, opens its port to the local network only, accepts that one key and turns password sign-in off.
3. Name the machine in your ssh configuration (`Host <name>`, `HostName <its address>`, `User <its user>`, `IdentityFile <the private half>`), then `agenv machine specs --host <name>` reads it and `agenv machine register --host <name> --id <short name>` keeps its row.
4. Choose a runner folder on it and send work: `agenv run --host <name> --runner-root <folder> <worktree> -- <command>`.
5. `agenv machine detach` removes the temporary server and, with `--open-firewall`, its firewall rule.

### BrowserSkill

On the target Windows account, set `%LOCALAPPDATA%\agenv\browser-skill.json` to the Chrome profile directories the agents use, for example `{"chromeProfiles":["Default","Profile 3"]}`. The list is required: agenv cannot infer which of the account's profiles belong to agents. Use the last component of each profile's **Profile Path** in `chrome://version`, not the display name. The check reads the standard Chrome `User Data` folder and uses display names from `Local State` when available.

`agenv machine browser-skill --host <name>` updates the CLI to the version pinned in `manifest.json`, starts the per-user daemon task and places a store shortcut. It reports live daemon connections separately from the per-profile check, so a closed but enabled profile passes and one connected profile does not hide another with no extension. `Secure Preferences` takes precedence over `Preferences` for the extension's record. Files in `Extensions` alone do not prove enablement. With Chrome connected, it opens a disposable loopback tab through BrowserSkill, clicks a test button and reads back the result for each connected Chrome instance. The check removes its temporary session when it finishes. Closed profiles can pass installation checks with the live check reported as deferred. The command exits 3 for a missing or disabled extension and exits 5 if a profile or the live check fails verification. It does not launch a closed Chrome profile or modify profile settings. The version, installer address, port and store URL are owned by `machineKit.browserSkill` in `manifest.json`.

The setup script and the runner half are for Windows machines today; another system stops with exit 70 and says so.

### The ping-admin watcher

A profile that carries a `pingAdmin` section (`tree`, the ping checkout; `state`, the folder for `answers.jsonl` and `watch.log`; optional `every` seconds) keeps the ping-admin watcher running on that machine through the hidden task `tasks.pingAdminWatch` in `manifest.json` (`\agenv-ping-admin-watch`, with the product prefix like every task agenv registers; the repair removes the `\daedal\ping-admin-watch` a runner held by hand before). The task starts at startup and at logon as the current user without a stored password (S4U), has no time limit, and restarts the watcher every minute up to 999 times. The checkout itself is not made here: the repair stops when `<tree>/scripts/ping-admin.ts` is missing.

`scripts/repair-ping-admin-watch-task.ps1` registers the task, starts the watcher when it changes the task and leaves a matching task alone; `-Check` writes nothing, and `verify.ps1 -Mode Live -HostChecks` fails while the task is missing or differs. Registering a startup trigger needs an elevated PowerShell. A profile without the section needs no task, and a task already there is not removed.

The watcher finds its token file itself (`PING_ADMIN_SECRETS`, else `~/.agenv/secrets/discord-ping.local.json`). The script only tests that the file exists, by path, and never opens it, so no output, log or task action can carry the token; a missing file fails both modes before any registration.

## The model routes

A runner session holds no sign-in, key or token. Its agent CLI reaches the model through a route on the runner that answers a placeholder token, and `agenv run --routes` keeps those routes until it is stopped. It reads these keys of the fleet settings file (`--fleet`, else `fleet.json` under the state root); the queue's own keys in the same file belong to the machinekit skill.

| Key | Meaning | Default |
| --- | --- | --- |
| `runners` | `[{ id, host }]`: each runner and the ssh host that reaches it | required |
| `routeToken` | The placeholder token a relay accepts | `relay` |
| `relays` | `[{ port, upstream, key, logDir }]`: a relay on this machine's loopback `port` to the proxy `upstream` (an http address on this machine); `key` `cli-proxy-api` puts that proxy's key in the placeholder's place, none passes the placeholder on | none; `logDir` `relay-logs/<port>` beside the settings |
| `tunnels` | `[{ runner, remote, local }]`: an ssh reverse forward from port `remote` on the runner's loopback to the relay port `local` here | none |
| `routesLog` | The routes' log, one line per relay start and tunnel event | `routes.log` beside the settings |

A relay listens on its port on this machine's loopback, refuses a request without the placeholder token before it reaches the proxy, puts the proxy's key in the token's place when its `key` says so (read once at start from `config.yaml` under `CLI_PROXY_API_HOME`, never written or logged), streams the answer back as it arrives and writes one JSON line per request to its day's file in `logDir`. If the local port is busy, the relay retries every quarter of a second. On the same machine, a second keeper for the same settings file exits with code 75 before it touches a port, a tunnel or the log.

A tunnel is one `ssh -N -R` from this machine that brings the runner's port `remote` to the relay port `local` here, so the key never reaches the runner. The local ssh outlives its keeper. The next keeper adopts it by matching its command line. Every minute the keeper checks which ports listen on the runner. After two readings with a port closed, it restarts that tunnel, ending the local process only if its PID still runs the matching ssh.

When ssh exits, the keeper retries the same forward after 10 seconds. Each consecutive exit within a minute of starting adds 10 seconds to the delay, up to one minute. A refused bind can mean another coordinator holds the port. The keeper logs possible contention and leaves the runner's listener alone. Retries continue until the bind succeeds or the keeper stops. A stale listener can hold the port until SSH or the operating system times out.

The keeper tests are in `test/machines-relay.test.mjs`, `test/machines-tunnels.test.mjs`, `test/machines-routes.test.mjs` and `test/run-once.test.mjs`.

### Diagnose a model request

Check model availability on each route separately. A listening port tells you nothing about which coordinator owns it. An HTTP 200 from `/v1/models` can carry an empty list. Check for the required model on that route before testing inference.

Triangulate by request time through the calling runtime, relay and next proxy. Read the typed outcome before changing sign-in, quota or routes. A relay-created 502 carries `relay_upstream_connection_failed` and logs `connection-failed` with the local socket code. A completed HTTP response from the next proxy, including a 502 or 429, passes through unchanged and logs `upstream-response`. An interrupted stream logs `stream-interrupted` with the status already sent. A request refused at this relay logs `rejected`.

When the same route returns an error and later succeeds, record each attempt separately. Before moving work to a restored route, verify one completed inference from the runtime that will call it, as [runtime preflight](./RUNTIME-PREFLIGHT.md) describes. If the original request may have reached its destination, resume the recorded work from its checkpoint after checking for effects. Keep route logs and any locally seen request details private.

## The queue moved

The queue, the sessions it starts, carry, model selection and the Claude quota guard run from the machinekit skill (`node scripts/queue/run.mjs --queue <file> [--watch]`, `--session`, `--sessions`, `--fetch`; its references hold the settings, decisions and model rules). `agenv queue`, and any command given one of their old options such as `--queue`, `--watch` or `--effort`, prints one line saying so, exits 2 and starts nothing.
