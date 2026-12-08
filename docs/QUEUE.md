# The queue: agent sessions on your runners

`agenv run --queue <queue file>` starts queued agent sessions on your runners whenever a session slot is free there. A pass reads every runner's load over SSH, notices the units that ended and brings their results home, picks in queue order every unit that fits a free slot, and starts the picks a few seconds apart. `--watch` runs a pass again one minute after each pass ends, so a slot an ended unit freed pulls the next unit within about a minute. `--shadow` runs the same pass and launches, writes and fetches nothing, so a new dispatcher can be compared with the one it replaces before it takes over. Attaching a runner and what it may hold is [MACHINES.md](./MACHINES.md).

A runner session holds no sign-in, key or token. Its agent CLI reaches the model through a route on the runner that answers a placeholder token (`agenv run --routes` keeps them, under The model routes), and its commits stay on the branch `fleet/<name>` of its own clone there until you fetch, read and sign them: `agenv run --fetch` prints the fetch line, and `agenv machine fetch` keeps the commit under a ref of its own. Each pass also carries them to `refs/rescue/<name>` on the repository's remote (Carry and the cut mark, below), so no commit lives only on a runner.

## Commands

| Command | What it does |
| --- | --- |
| `agenv run --queue <file> [--watch \| --shadow]` | One pass, a pass every minute, or a pass that starts nothing |
| [`agenv queue add`, `edit`, `remove`](#editing-the-queue) | Change one row by ID while the watcher runs |
| `--skip`, `--hold`, `--release`, `--retry <ids>` | Change the kept state: skipped and held units wait, a released one may start, a retried one starts again as `<name>-r<n>`; under `--watch` they apply at the first pass |
| `--only <ids>`, `--place <id>=<runner>`, `--cap <n>`, `--effort <id>=<level>` | Every pass of this command: only these units, this runner, this many sessions a runner, this effort |
| `agenv run --session <name> --runner <id or auto> --prompt <file> [<checkout>@<commit>]` | Starts one session by hand, with `--write`, `--model`, `--effort`, `--minutes`, `--branch` and `--inputs <folder>` |
| `agenv run --sessions [--runner <id>] [--session <name>]` | One line a session: done, or running since when and how long silent, and how often it was continued |
| `agenv run --fetch <name> --runner <id> [--also <path>[=<name>]]` | Brings a session's results home and prints the branch to fetch |
| `agenv run --routes` | Keeps the relays and runner tunnels the settings name, until stopped |

A pass exits 0; a pass that could not read the queue or the state exits 1, and `--watch` logs the failure and runs the next pass on time. `--session` and `--fetch` exit 70 when the runner could not take or give the session, and `--session --runner auto` exits 75 when every runner is full.

## Editing the queue

Operators and their scripts must not write the queue file directly. Use these commands on the same machine as the watcher, against the same existing file:

```sh
agenv queue add --queue QUEUE.json --from row.json
agenv queue edit --queue QUEUE.json --id EXAMPLE-01 --from patch.json
agenv queue remove --queue QUEUE.json --id EXAMPLE-01
```

`row.json` contains one [queue row](./QUEUE-SETTINGS.md#the-queue-file-and-the-state) with a new `id`. A patch is one JSON object, such as `{"effort":"high"}`; it replaces only the top-level fields it names and cannot change `id`. Editing or removing a missing or ambiguous ID is an error. Removing a row does not stop a running session or clear its saved state. `--json` selects JSON output. Exit 2 means invalid input; exit 4 means the queue was busy or kept changing and the edit was not written; exit 5 reports an I/O or queue read failure.

The operator commands, autofill and cut marks use the same exclusive `<file>.lock`, with the writer's PID and acquisition time in milliseconds since 1970. A dead PID can be reclaimed immediately; an incomplete lock can be reclaimed after 60 seconds because creating the lock and writing its metadata are consecutive local file operations. A live PID is not displaced just because the lock is old. Writers wait up to five seconds for the lock, and reapply their ID-level edit on a fresh snapshot if the hash changed before the rename. A writer that ignores the lock can still race the final comparison, so upgrade the watcher and switch all scripts to these commands together.

Each changed snapshot appends one JSON line to `<file>.writes.jsonl` under the lock: `at`, `writer`, `pid`, `idsAdded`, `idsRemoved`, `revisionBefore` and `revisionAfter` (SHA-256 of the exact file bytes). Compare one line's after hash to the next line's before hash to spot an unrecorded change. No-op edits do not get a line. The queue rename and record append are separate filesystem operations: a crash between them can leave a gap, and an append error reports that the queue was already updated. Check the file before retrying in that case.

## A runner's limits

See [runner limits and reservations](./QUEUE-SETTINGS.md#a-runners-limits).

## The fleet settings

See [fleet settings and defaults](./QUEUE-SETTINGS.md#the-fleet-settings).

## Replenish the queue during watch

See [autofill configuration and candidate format](./QUEUE-SETTINGS.md#replenish-the-queue-during-watch).

## The queue file and the state

See the [queue and state file formats](./QUEUE-SETTINGS.md#the-queue-file-and-the-state), [placement options](./QUEUE-SETTINGS.md#placing-a-unit), and [how to hold a model](./QUEUE-SETTINGS.md#holding-a-model).

## The dispatch check

`preflight.command` is a program and its arguments, run on this machine for each unit that has a runner with a free slot, before it takes the slot; its first word is `node` or an absolute path, and `{ledgerEntry}`, `{repository}`, `{workspace}`, `{files}` (the unit's paths joined by `, `), `{prompt}` (the unit's prompt file), `{id}` and `{name}` take the unit's values. An argument that is only a placeholder with no value is left out together with the flag before it. `preflight.also` lists further checks in the same form, run in order once the command passes. Exit 0 lets the unit start, and the first `block` a JSON answer carries is appended to the prompt; any other exit holds the unit, logs the answer's `faults` (or what it printed) once, and leaves the slot to the next unit. A batch whose `files` name no path gives the check nothing to compare, so it starts without the check, with a log line saying so, and the [Collisions rule](./QUEUE-DECISIONS.md#decisions) decides what runs beside it. A shadow pass runs the check too, so it shows what would be held.

For a `node …/brief.mjs` dispatch check without explicit `--snapshots`, the queue fetches `origin/main` for the named repositories and the Git checkouts with open TODO ledgers under `--scan`. It passes temporary copies of the fetched `docs/` to the brief; ledger files still come from the leader's checkouts, and their branches, index and working files stay untouched. The queue reuses these copies within a pass and removes them afterward. If a fetch fails, the check holds the unit instead of reading stale captures. Shadow passes do not fetch and use the local `origin/main` refs.

## Queue wait alerts

The state keeps `waits`, by unit ID: `{ passes, reason, alerted }`. A live pass counts a dispatch-check hold, a missing-skill hold, or a wait on a ledger entry another unit is serving. A full runner alone is not a hold. A new reason replaces the previous one without breaking the streak; a pass where no such block is observed resets the count. Shadow passes and discarded plans do not count.

After five consecutive observations, `queue-alerts.md` lists the unit ID, count and latest reason, and `pass done` names the alerted IDs. Exit 2 from any dispatch check is a queue row fault and alerts on the first observation. An alert stays until the unit starts (or a live session is adopted) or the row is skipped or removed. If the block was not observed on the latest pass, the entry says so and shows the last reason. The active wait list is refreshed without removing found-result alerts. Queue validation faults also alert on their first observation and clear on repair or removal. The state records their reasons in `preflightHeld` alongside dispatch holds so the CIC gate can show the reason for a linked unit as `대기열에서 막힘`.

## Decisions

See the [dispatch decisions and their tests](./QUEUE-DECISIONS.md#decisions).

## Carry and the cut mark

For an ended session, the watcher takes the first `DONE` or `BLOCKED` last non-empty line from `<session>/out/STATUS.md`, `<session>/work/STATUS.md`, and `<session>/work/out/STATUS.md` in that order, falling back to the wrapper record or legacy `<session>/STATUS.md` when none has a terminal line.

A runner holds no sign-in, so a session's commits used to sit in its work checkout until someone fetched them: one DONE session's nine commits stayed on its runner for two hours, and a session its time limit cut ended with its commits unpushed while its ledger line still read as in progress. `src/machines/carry.mjs` carries them, and a pass marks the sessions that did not finish.

- Carry. The watcher reads the session's `work` checkout over SSH. It fetches the head into `refs/agenv/carry/<name>` in the workspace checkout and, when no origin branch holds it, pushes it from the workspace to `refs/rescue/<name>` on that checkout's origin. A rewritten head can move the rescue ref; no branch is created, moved or deleted. Pushes never ask for sign-in and still run the workspace's pre-push hook. If the `work` head matches the last carry, the watcher skips fetching and pushing it, but still checks the other clones.
- Other clones. Carry looks one or two directory levels below the session root, skipping the top-level `work`, `out`, `config`, `tmp` and `inputs` trees and stopping at each clone it finds. An extra clone must match a workspace checkout by repository name and origin; its runner-side URL is never the push destination. Carry uses the same ref names in that repository, and skips the push if its origin branch already contains the head or its rescue ref already points to it. Only one clone per repository can use the session's rescue ref.
- Evidence. The queue's `carried` SHA and destination and a successful `carry` log line describe `work`; an extra clone's failure can appear in `carry FAILED`. A discovery report or a DONE receipt does not show that another repository holds a commit. Check the commit against the origin branches and rescue ref of that repository before treating it as preserved. An already ended session with a carry record is not part of the backlog scan.
- Cut mark. Unless the session reported an accepted `DONE` or `BLOCKED` line, the watcher cuts it if it hits its time limit, exits nonzero, stops without the wrapper's `out/DONE` marker, or has its head on no remote after carry. The pass appends `cut: <machine> <runnerRoot>/sessions/<name>/work, <last commit> (carried to refs/rescue/<name>)` to its unit's `ledgerEntry` in the queue file (`not carried: <reason>` when the carry failed), moves the launch to `cut` in the state and puts the unit back in the queue as a retry, to run as `<name>-r<n>`; it is never marked done. A unit cut three times is held, and `--release` starts it again. A session that ended on its own `BLOCKED` line is never cut, whatever its exit: it named its blocker, and the same prompt meets it again, so the unit stays ended until its prompt or inputs change and `--retry` starts it. A `DONE` session stays ended for landing even if carry fails; the watcher logs the carry failure without queuing a retry. The dispatch check and ledger-entry rule read the entry without its cut notes.

During `--watch`, after dispatch and result collection, the watcher can scrub up to three old session folders per pass. It takes only ended or cut launches it can still map to a workspace checkout, with a local `refs/agenv/carry/<name>` or `refs/rescue/<name>` in that checkout and a `VERDICT.md` stamped as landed. The stamp can already be in `resultsDir/<actual-session-name>/` or still be in the runner session folder; in the latter case the watcher copies it to the leader before removing anything, without replacing an existing stamp. A drop or a DONE line alone does not qualify. `--shadow` and one-shot passes never scrub. The leader's results and refs stay in place.

On the runner, the checkout must still match a preserved head. Live wrappers, local Git work, extra checkouts, and linked targets keep the folder. Before removal the runner calls the installed noise-scrub directory capture guard; if the guard is missing or cannot verify collection, the folder stays. See [`scrubCapture`](./QUEUE-SETTINGS.md#runner-session-cleanup) for runner-accessible collection records.

## The model a unit runs on

The picker reads the [work-kind table](../src/machines/work-kinds.mjs), checks Claude quota, and observes route cooldowns. Set `models.claudePacing` to `false` in `fleet.json` to admit Claude without a daily allowance when the current quota and forecast allow it. The default (`true`) enforces the daily allowance. The watcher uses the settings it reads at the start of each pass. See [model selection](./QUEUE-MODELS.md) for the admission rules and how to preview before dispatch.

## A session on the runner

`<runnerRoot>/sessions/<name>` holds `prompt.txt`, `launch.json` (mode, model, minutes, effort, CLI, routes, environment), `work/` (the `fleet/<name>` clone with `inputs/`), `config/` (CLI settings and links to `~/.claude/skills`), `out/` (`stream.jsonl`, `result.md`, `continues.json`, `session.json`, `status.json`, `DONE`, `runner.log`), `pid.txt` and `branch.txt`. The wrapper `<runnerRoot>/bin/agenv-session-run.mjs` (`src/machines/session-run.mjs`, copied on change) runs the CLI with long foreground limits and no background tasks. In default permission mode a write session allows Bash for the main agent and its subagents, but denies direct `git push` and `git send-pack`, commit and tag signing, `gh`, GPG and `uv`, `python`, `docker` or `codex` not in `needs`; a read session denies Bash and file edits. Non-interactive Bash sources `<runnerRoot>/bin/runner-guard.sh` (`src/machines/runner-guard.sh`, copied on change) via `BASH_ENV` (`sessionEnv` can override it): it permits kills by PID but refuses `taskkill` by image or filter and `killall` after a runner lost all sessions to one such kill on 2026-12-03. A write session with STATUS.md in its prompt and no last line starting DONE or BLOCKED continues its conversation up to three times, never after a continuation that left STATUS.md unchanged. It waits for its processes (up to 30 minutes) and its route, with five minutes left; route-ended runs count apart (up to four). `--resume <dir> [--note <file>]` and `--after <dir> [--note <file>]` continue a session by hand or deliver a note as one turn. Tests: `test/machines-session-run.test.mjs`, `test/machines-session.test.mjs`.

If the Windows CLI exits with `0xC0000409`, the wrapper tries one resume in the same checkout and conversation before the queue sees the final exit. The write session's prompt must name STATUS.md, there must be no DONE or BLOCKED line, and it needs a conversation ID, a working route and at least five minutes of its budget. The resume counts separately. A second fail-fast or a resume that gives no answer leaves a nonzero exit for the queue. `continues.json` records each child PID, exit code and observed exit time, even if the resume succeeds.

## The model routes

`agenv run --routes` keeps the routes your runner sessions name (`routes`) until it is stopped. A relay listens on its port on this machine's loopback, refuses a request without the placeholder token before it reaches the proxy, puts the proxy's key in the token's place when its `key` says so (read once at start from `config.yaml` under `CLI_PROXY_API_HOME`, never written or logged), streams the answer back as it arrives and writes one JSON line per request to its day's file in `logDir`. A tunnel is one `ssh -N -R` from this machine that brings the runner's port `remote` to the relay port `local` here, so the key never reaches the runner. A relay whose port another process holds takes it within a quarter of a second of it coming free, so a keeper started before the one it replaces is stopped keeps the routes down for under a second. A tunnel's ssh outlives the keeper that started it, and the next keeper takes over each one it finds by its command line. An ssh that exits starts again after 10 s, 10 s more for each exit within a minute of its start, at most a minute; one the runner refused because an sshd whose client is gone still held its port has that sshd stopped first; and every minute each runner is asked which tunnel ports listen there, and one closed for two readings while its ssh runs is restarted, its ssh ended only while that process number still runs it. Tests: `test/machines-routes.test.mjs`.

## What the earlier launcher did that this does not

Moving the launcher here dropped what nothing used any more: a hold file from the account guard (it holds at 0%), copying the renamechk skill to runners (the runner skill sync links every skill), a local folder or extra refs as a session's work, the rea MCP files, finishing wrappers from before continuation existed, and the stall line in the log (a board reads the state's free slots and waiting units instead).
