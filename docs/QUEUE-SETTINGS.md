# Queue settings and state

Configuration and file formats for the [runner queue](./QUEUE.md).

## A runner's limits

Each runner has a session cap, free memory and disk floors, reservations for memory and disk, a priority class and whether it avoids visual work. Its row in your register wins over its entry in the settings, which wins over the settings' defaults. `--watch` reads both files again before every pass. On a shared machine, a lower cap, a memory floor, `priority: "BelowNormal"` (or `Idle`) and `avoidVisual` keep sessions from getting in the way. The pass lowers runner processes still at Normal, and sessions pass their class on to what they start. The priority classes are `Idle`, `BelowNormal`, `Normal` and `AboveNormal`.

The queue and `--session --runner auto` keep the `minFreeGB` RAM floor and also require free disk of at least `minFreeGB + sessionReserveGB × (running sessions + new starts)`. Free disk is the smaller reading from the Windows system drive and the drive containing `runnerRoot`, in GiB. Unread disk pauses new starts. The pass budgets each pick against the same reading and notes the disk floor once in its runner summary if it reduces room. This does not stop running sessions or change `--session --runner <id>`.

The 51 GiB disk default rounds up 101.4 GB of Docker volumes divided by the two sessions active during a disk-full incident. The volume total includes older data; this is a conservative starting allowance, not measured per-build growth. Tune it to peak disk growth on your runners. `0` disables the per-session part, not the base disk floor.

The queue also requires free physical memory of at least `minFreeGB + sessionReserveMemGB × new starts` for the pass. The reading already reflects live sessions, so only new picks count toward the reservation. The pass logs when memory limits starts. `0` disables the reservation, not the RAM floor. This is a snapshot budget, not a limit on how much memory a session can use later.

The 6 GiB memory default comes from four snapshots of 13 active sessions on a Windows runner. The busiest session used 4.73 GiB of sampled private working set, including 2.10 GiB from `chrome-headless-shell`. The default rounds up and adds 1 GiB for shared pages and sampling gaps. Tune it for the workloads on your runners.

The queue counts one CI job per GitHub Actions `Runner.Worker` process on the runner. Set `runners[].ciWsl` to also count workers in that runner's Linux distribution. The queue subtracts the larger of `ciReserve` and `CI jobs × ciSeatCost` from the session cap (down to zero). A CI job was measured using 3.4 CPU threads (2026-12-06), so `ciReserve` defaults to one seat to leave room before a job arrives. This is a scheduling allowance, not a CPU guarantee. Set `"ciReserve": 0` at the fleet level or on an individual `runners[]` entry to remove the idle reservation; running jobs still reduce the cap unless `ciSeatCost` is also `0`. With a positive job cost, an unread CI count pauses new starts without stopping existing sessions. The pass logs which CI limit reduced the cap.

## The fleet settings

Your own file: `--fleet <file>`, else `fleet.json` in agenv's state folder (`--state-root`). It holds every value of your machines; the product holds none.

| Key | Meaning | Default |
| --- | --- | --- |
| `runners` | `[{ id, host, machine, gpu, cap, minFreeGB, sessionReserveGB, sessionReserveMemGB, priority, avoidVisual, drain }]`: `id` names the runner in the state and log; `host` is its SSH host; `machine` matches the register's `host`. `gpu: true` takes GPU units. `drain: true` (or `{ by, since, reason }`) stops new queue starts until cleared | required; `drain` is off by default |
| `incidents` | Named boolean flags for `notOn` release conditions, for example `{ "incident-example": true }`. Set a flag to `false` or remove it when the incident ends | none |
| `register` | A matching machine row can override `cap`, `minFreeGB`, `sessionReserveGB`, `sessionReserveMemGB`, `priority` and `avoidVisual` with `sessionCap`, `reserveFreeGB`, `sessionReserveGB`, `sessionReserveMemGB`, `sessionPriority` and `avoidVisual`, respectively | none |
| `runnerRoot` | The folder on each runner that holds `sessions/`, `bin/`, `shared/` and the bare repositories | required |
| `workspace` | The folder here that holds your repository checkouts by name | required |
| `agentCli` | The agent CLI on the runners, absolute or under `runnerRoot`; its sessions count as its processes under `<runnerRoot>/agents` | required |
| `routes` | `{ claude, gpt }`: the model routes a session reaches on its runner; GPT and Grok require `gpt` (opencodex) | `claude` required |
| `routeToken` | The placeholder token the routes take | `relay` |
| `cap`, `minFreeGB` | Session cap and minimum free RAM and base disk space, for runners that do not override them | 6, 3 |
| `sessionReserveGB` | Additional disk space per running or new session; a nonnegative number in GiB | 51 |
| `sessionReserveMemGB` | Additional free physical memory per new queued session; a nonnegative number in GiB | 6 |
| `ciReserve`, `runners[].ciReserve` | Minimum whole session seats reserved for CI; the runner entry overrides the fleet value, and `0` removes the minimum | 1 |
| `ciSeatCost` | Whole session seats reserved per running CI job; `0` disables only the per-job cost | 1 |
| `runners[].ciWsl` | Optional WSL distribution to query for additional CI jobs on that runner | Windows workers only |
| `inputsRoot` | The folder a unit's `prompt` and input paths are read under | `workspace` |
| `state`, `log` | The queue state and the pass log | `queue-state.json`, `queue-launch.log` beside the queue file |
| `inputsDir`, `promptsDir`, `resultsDir` | Staged inputs, copies of the launched prompts, the results brought home | `session-inputs`, `launched-prompts`, `sessions` beside the queue file |
| `cliVersion`, `runnerNode` | The CLI version a session records; node on the runners | none, `C:/Program Files/nodejs/node.exe` |
| `sessionEnv`, `sessionPath` | Environment every session gets, and folders put first on its PATH | none |
| `sessionPrompts` | `{ continuePrompt, routePrompt }`: your wording of the turns that continue a session | English wording |
| `promptNotes`, `promptReplace` | Notes appended to every launched prompt, and `[from, to]` pairs replaced once | none |
| `skipFolders` | Input folder names never copied, beside `node_modules`, `.git` and any `*.local` | none |
| `preflight` | `{ command: [...], also: [[...]] }`: your dispatch check and any further checks, run for each unit about to take a slot (see [dispatch check](./QUEUE.md#the-dispatch-check)) | none |
| `sweep`, `alertFile` | `{ hours, skip }`: how far back a pass looks for finished sessions nobody brought home, and name patterns of sessions another pipeline brings home; the file for found results and active queue wait alerts | 24 and none; `queue-alerts.md` beside the state |
| `models` | The [model rule and its files](./QUEUE-MODELS.md) | see model selection |
| `relays` | `[{ port, upstream, key, logDir }]`: a relay on this machine's loopback `port` to the proxy `upstream` (an http address on this machine); `key` `cli-proxy-api` puts that proxy's key in the placeholder's place, none passes the placeholder on | none; `logDir` `relay-logs/<port>` beside the settings |
| `tunnels` | `[{ runner, remote, local }]`: an ssh reverse forward from port `remote` on the runner's loopback to the relay port `local` here | none |
| `routesLog` | The routes' log, one line per relay start and tunnel event | `routes.log` beside the settings |

## Replenish the queue during watch

Set `autofill.command` in the fleet settings to an argument array beginning with `node` or an absolute executable. The watch runs this command without a shell when the waiting count that can use free seats is below the fleet's free seats. The request cap is the shortage plus one spare so the next vacancy between passes already has work. Keep the command read-only. Manual passes, `--shadow`, and restricted watches using `--only` skip replenishment.

The command reads one JSON object on stdin with `workspace`, `freeSeats`, `waiting`, `limit`, `occupied` (ledger references already claimed, including results waiting to land), `activeNames` (live runner sessions) and `existingIds`. It returns `{"candidates": [...]}` on stdout, in priority order. Each candidate has a stable `id` and session `name`, a `repository`, `ledgerEntry`, `title`, relative `files`, and inline `promptText`. The watcher stores each prompt and appends its queue unit, keeping existing rows and applying the usual dispatch checks and model admission. The work-kind table classifies each candidate's deliverable. Autofill pins Sol at high effort for ordinary work, Grok at xhigh for clerical kinds, and the kind's Claude route and effort for creative work.

An operator row keeps claiming its ledger entry after its session ends if the entry is still `진행` or `보류`. An open entry whose `담당` field names a queued unit by name or ID also claims the entry, even if that row has no ledger reference. Autofill checks both new candidates and rows already waiting. A finished unit's claim ends when the entry closes, when a landing or drop is recorded, or six hours after the session ends, whichever comes first. Six hours rounds up the longest measured wait (5.4 hours across 38 landed branches in the ledger landing audit).

A landing or drop can be recorded in the open entry as `<id-or-session> 판정 land` or `<id-or-session> 판정 drop` (also `<id-or-session>: landed` or `<id-or-session>: dropped`), or in `resultsDir/<actual-session-name>/VERDICT.md` as `Verdict: landed` or `Verdict: dropped`. A `DONE` line or a plan to land is not a landing. The watcher reads entries through the installed todo-split readers and the session-defrag owner reader beside them. It looks beside the configured `brief.mjs` first, then in the user's `.agents/skills` and `.claude/skills`. With no ledger reader installed it still protects explicit operator references during the six-hour window, but cannot resolve aliases, read the owner field or detect closure from the ledger itself.

## The queue file and the state

The queue is `{ units: [...] }`, other keys kept for you. A unit has `id`, `name` (the session's name: lowercase letters, digits and dashes), `repository` and `base` (`<repository>@<ref>`), `prompt`, `files` (the paths it may edit, or `<repository> (batch; ...)`), `inputs`, `minutes`, `machineClass`, `startNow` and `ledgerEntry`, and may have `parallelSafe`, `visual`, `skills`, `kind`, `model`, `modelPinned`, `effort`, `title`, `account` and `routeKey`. Account and route keys identify an already-bound upstream account or route for admission; they do not change which credentials or URL the launcher uses. Omit them for a relay that selects an account itself. An input `inputs/<file>` is that file at the root of the unit's repository; any other input is a path under `inputsRoot`, copied unless the unit works in `inputsRoot`'s own repository and that repository tracks the path (it is then already in the session's checkout), and a folder over 50 MB is copied once per runner, read-only, and linked into each session.

Change rows through [the queue edit commands](./QUEUE.md#editing-the-queue), not by writing the queue file directly.

A row that fails queue validation is skipped for that pass, not removed or added to the operator's `skip` list. Other rows can still launch. The watcher logs one warning per malformed row in each pass, naming its ID (or its position if there is no usable ID) and the rule it broke. Malformed rows do not count as waiting work; a corrected row is eligible again on the next read. An unreadable queue, invalid JSON, or a document without a `units` array still stops the whole pass. In watch mode the next pass retries the read.

The state keeps `launched` (id to `{ name, host, at, kind, model, minutes, effort }`, and once ended `ended, endStatus, fetch, tip, last`), `skip`, `hold`, `retry`, `noCheckout`, `skillHeld`, `throttled` (model-wide cooldown timestamps), `throttledScopes` (account or route cooldown timestamps), `throttleEnds` (recent unscoped end timestamps by model), `carried` (session name to `{ sha, to, at }`, its head and where it is: `refs/rescue/<name>` or the origin branch holding it, with `error` after a failed carry), `cut` (id to the cut launches, each `{ name, host, at, ended, endStatus, sha, why, note }`) and `lastPass` (`at, launched, waiting, free`, and `waitingFor`: per runner, the waiting units it could start once it had a slot, excluding known dispatch-check and model holds). A board that shows your runners' free slots reads `lastPass` beside them. A key is added, never renamed. You may add to or take from `hold` and `skip` in the file while the watch runs: a pass that saves keeps the additions and removals made since it read them, and a launch reads both lists from the file again just before it starts its session. Marks in `throttled` and `throttledScopes` are kept the same way ([Holding a model](#holding-a-model)).

### Runner session cleanup

Optional `scrubCapture.repo` and `scrubCapture.snapshots` are lists of absolute directories accessible to the runner's SSH account. They supply noise-scrub with the ledgers and verbatim prompt snapshots that will remain after the session folder is removed. If neither list is given, an input that needs a collection record keeps its folder. Successful cleanup (or an already absent folder) adds `scrubbed` to its launch or cut record so the watcher does not probe it again.

### Placing a unit

- **`machineClass`** accepts configured runner IDs or machine names, matched as whole names without regard to case. `"MACHINE-A"` pins a unit to that runner; `"MACHINE-A or MACHINE-B"` limits it to those two. If none of the named runners can take a new session, the unit waits rather than running elsewhere. The watcher logs a capacity or eligibility wait once while its reason stays the same. A class with no matching name does not pin the unit; `"GPU"` still requires a GPU runner.
- **`notOn`** is an optional array of exclusions, for example `"notOn": [{"machine":"MACHINE-B","why":"incident-example","until":"incident-example"}]`. `machine` matches a runner ID or machine name without regard to case. `why` names the missing tool or incident. `until` takes an ISO date (midnight UTC), an ISO timestamp with a time zone, a case-sensitive flag name in the fleet's `incidents`, or `drain:<runner ID or machine name>` for a configured runner. Each pass ignores the exclusion once the time arrives or the flag or drain clears, without editing the row. A missing or invalid release condition leaves the exclusion in force. An active exclusion also applies to `--place`. Legacy strings such as `"MACHINE-B"` still exclude indefinitely.
- **`startNow`** is a preference, not a pin. A named runner gets that preference only if it is eligible and has a free slot. A negated name in the note neither prefers nor excludes that runner. `--place` can override the class and visual preferences, but not an active `notOn` or the leader and drain guards. If the `--place` runner is marked down, fallback still follows the row's class and exclusions.

### Holding a model

A `throttled` entry is a model name and a time in milliseconds since 1970 (`Date.parse("2026-12-13T00:00:00Z")`); a pass sets one when a session ends on a billing stop or a pair of 429s, and a model is cooling down from its mark until 30 minutes after it. To hold a model for days, write a mark in the future into `throttled` in the state file while the watch runs, one entry for each model name a unit may carry (for example `"gpt-6.2-sol"` and `"gpt-6.2-astra"`): the hold ends 30 minutes after the time you wrote, so write the time you want it to end minus 30 minutes. `throttledScopes` holds an account (`"account:<id>"`) or route (`"route:<id>"`) the same way. See [model selection](./QUEUE-MODELS.md) for which rows wait or can use another route during cooldown. A model-wide Sol or Grok mark triggers Sonnet overflow for eligible work; use the row's `hold` state to stop that unit from launching on any model. To end a hold early, delete its entry or write an earlier time. A pass that saves keeps what you wrote: a mark the pass did not change since it read the file takes the file's value, and a mark the pass changed (it recorded a new stop for that model) takes the later of its value and the file's. Edit the file's marks only while no other process writes it, and keep the JSON valid, as a pass refuses a state file it cannot read.
