# Queue fleet settings

The [queue](./QUEUE.md) uses these settings to decide where work can start.

## A runner's limits

Each runner has a session cap, free memory and disk floors, reservations for memory and disk, a priority class and whether it avoids visual work. Its row in your register wins over its entry in the settings, which wins over the settings' defaults. `--watch` reads both files again before every pass. On a shared machine, a lower cap, a memory floor, `priority: "BelowNormal"` (or `Idle`) and `avoidVisual` keep sessions from getting in the way. The pass lowers runner processes still at Normal, and sessions pass their class on to what they start. The priority classes are `Idle`, `BelowNormal`, `Normal` and `AboveNormal`.

The queue and `--session --runner auto` keep the `minFreeGB` RAM floor and also require free disk of at least `minFreeGB + sessionReserveGB × (running sessions + new starts)`. Free disk is the smaller reading from the Windows system drive and the drive containing `runnerRoot`, in GiB. Unread disk pauses new starts. The pass budgets each pick against the same reading and notes the disk floor once in its runner summary if it reduces room. This does not stop running sessions or change `--session --runner <id>`.

The 51 GiB disk default rounds up 101.4 GB of Docker volumes divided by the two sessions active during a disk-full incident. The volume total includes older data; this is a conservative starting allowance, not measured per-build growth. Tune it to peak disk growth on your runners. `0` disables the per-session part, not the base disk floor.

The queue also requires free physical memory of at least `minFreeGB + sessionReserveMemGB × new starts` for the pass. The reading already reflects live sessions, so only new picks count toward the reservation. The pass logs when memory limits starts. `0` disables the reservation, not the RAM floor. This is a snapshot budget, not a limit on how much memory a session can use later.

The 6 GiB memory default comes from four snapshots of 13 active sessions on a Windows runner. The busiest session used 4.73 GiB of sampled private working set, including 2.10 GiB from `chrome-headless-shell`. The default rounds up and adds 1 GiB for shared pages and sampling gaps. Tune it for the workloads on your runners.

The queue counts one CI job per GitHub Actions `Runner.Worker` process on the runner. Set `runners[].ciWsl` to also count workers in that runner's Linux distribution. With reservations enabled, an unread CI count pauses new starts there without stopping existing sessions. The pass log reports any cap reduction once in its runner summary. The default trades one session seat for one job: five concurrent CI shards saturated a runner at 22 sessions, so the default would leave 17 seats in that case. This is a starting reservation, not a measured memory ratio; raise the cost for heavier jobs.

## The fleet settings

Your own file: `--fleet <file>`, else `fleet.json` in agenv's state folder (`--state-root`). It holds every value of your machines; the product holds none.

| Key | Meaning | Default |
| --- | --- | --- |
| `runners` | `[{ id, host, machine, gpu, cap, minFreeGB, sessionReserveGB, sessionReserveMemGB, priority, avoidVisual, drain }]`: `id` names the runner in the state and log; `host` is its SSH host; `machine` matches the register's `host`. `gpu: true` takes GPU units. `drain: true` (or `{ by, since, reason }`) stops new queue starts until cleared | required; `drain` is off by default |
| `register` | A matching machine row can override `cap`, `minFreeGB`, `sessionReserveGB`, `sessionReserveMemGB`, `priority` and `avoidVisual` with `sessionCap`, `reserveFreeGB`, `sessionReserveGB`, `sessionReserveMemGB`, `sessionPriority` and `avoidVisual`, respectively | none |
| `runnerRoot` | The folder on each runner that holds `sessions/`, `bin/`, `shared/` and the bare repositories | required |
| `workspace` | The folder here that holds your repository checkouts by name | required |
| `agentCli` | The agent CLI on the runners, absolute or under `runnerRoot`; its sessions count as its processes under `<runnerRoot>/agents` | required |
| `routes` | `{ claude, gpt }`: the model routes a session reaches on its runner; GPT and Grok require `gpt` (opencodex) | `claude` required |
| `routeToken` | The placeholder token the routes take | `relay` |
| `cap`, `minFreeGB` | Session cap and minimum free RAM and base disk space, for runners that do not override them | 6, 3 |
| `sessionReserveGB` | Additional disk space per running or new session; a nonnegative number in GiB | 51 |
| `sessionReserveMemGB` | Additional free physical memory per new queued session; a nonnegative number in GiB | 6 |
| `ciSeatCost` | Whole session seats reserved per running CI job; `0` disables the reservation | 1 |
| `runners[].ciWsl` | Optional WSL distribution to query for additional CI jobs on that runner | Windows workers only |
| `inputsRoot` | The folder a unit's `prompt` and input paths are read under | `workspace` |
| `state`, `log` | The queue state and the pass log | `queue-state.json`, `queue-launch.log` beside the queue file |
| `inputsDir`, `promptsDir`, `resultsDir` | Staged inputs, copies of the launched prompts, the results brought home | `session-inputs`, `launched-prompts`, `sessions` beside the queue file |
| `cliVersion`, `runnerNode` | The CLI version a session records; node on the runners | none, `C:/Program Files/nodejs/node.exe` |
| `sessionEnv`, `sessionPath` | Environment every session gets, and folders put first on its PATH | none |
| `sessionPrompts` | `{ continuePrompt, routePrompt }`: your wording of the turns that continue a session | English wording |
| `promptNotes`, `promptReplace` | Notes appended to every launched prompt, and `[from, to]` pairs replaced once | none |
| `skipFolders` | Input folder names never copied, beside `node_modules`, `.git` and any `*.local` | none |
| `preflight` | `{ command: [...], also: [[...]] }`: your dispatch check and any further checks, run for each unit about to take a slot (below) | none |
| `sweep`, `alertFile` | `{ hours, skip }`: how far back a pass looks for finished sessions nobody brought home, and name patterns of sessions another pipeline brings home; the file for found results and active queue wait alerts | 24 and none; `queue-alerts.md` beside the state |
| `models` | The model rule's files, below | below |
| `relays` | `[{ port, upstream, key, logDir }]`: a relay on this machine's loopback `port` to the proxy `upstream` (an http address on this machine); `key` `cli-proxy-api` puts that proxy's key in the placeholder's place, none passes the placeholder on | none; `logDir` `relay-logs/<port>` beside the settings |
| `tunnels` | `[{ runner, remote, local }]`: an ssh reverse forward from port `remote` on the runner's loopback to the relay port `local` here | none |
| `routesLog` | The routes' log, one line per relay start and tunnel event | `routes.log` beside the settings |
