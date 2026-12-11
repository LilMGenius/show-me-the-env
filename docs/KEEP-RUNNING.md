# Programs kept running

Owner of the `keepRunning` rules the [contract](./CONTRACT.md#programs-kept-running) points to.

The profile's `keepRunning` list names each background program the person keeps running across reboots, one object per program (`schemas/profile-manifest.schema.json`):

| Field | Meaning |
| --- | --- |
| `id` | Lowercase words joined by hyphens; the program's task is `agenv-<id>`. |
| `start` | The command that starts it, program first. The program is a bare name, an absolute path or a `{HOME}` path; a bare name is resolved to its absolute path when the task is written, so the logon PATH never decides it, and `{HOME}` expands like every other profile path. |
| `health` | Optional command that exits 0 while the program answers. |
| `ownedBy` | The service or task that already keeps the program running (a Windows service, the program's own restart task). Such an entry has no `start`: agenv never registers a second copy and only runs its `health`. |
| `replaces` | Optional names of hand-made tasks the entry takes over; `agenv load` deletes each only after `agenv-<id>` is registered and its `health` answers. |

A profile that keeps ima2, BrowserSkill and Tailscale up gives ima2 a `start` (one `agenv-ima2` logon task, written once) and gives `bsk` (its `agenv-bsk-daemon` task) and `tailscale` (its Windows service) an `ownedBy` and a `health`: load registers nothing for those two, and `verify.ps1 -Mode Live` prints one line for each of the three and fails the one whose `health` does not answer. A `start` entry cannot take a task name the product registers itself (`tasks.*.taskName`, `agenv-bsk-daemon`); it is refused as `entry-invalid`.

On Windows `agenv load` makes each entry with a `start` the hidden current-user logon task `agenv-<id>` (`src/platform/keep-running.mjs`): `wscript.exe` runs the product launcher `launchers/keep-running.vbs`, installed where `tasks.keepRunning.launcher` names, which starts the command with no window (a `start` word therefore cannot hold a double quote). The policy is `tasks.cliProxyApi`'s: `999/PT1M` failure restart, runs and keeps running on battery, no time limit. Task Scheduler's own failure restart starts again only a task that failed to start, not one whose program exited with a code other than 0 (measured 2026-12-05 on a runner: last result 1, no restart in 160 seconds), so the launcher applies the same count and interval itself: a program that exits 0 is done, any other exit starts it again one interval later, up to the count. The task keeps the policy for a task that fails to start, and the principal is the person registering it at least privilege, so no administrator right is needed, and the description `agenv keepRunning <id>` marks it as this list's. A registration that already matches is not written again; one that differs in its action, trigger, restart, battery or time-limit settings is written over with `schtasks /Create /XML`. When `health` does not answer, load starts the task and waits up to 30 seconds for it. A task the list marked whose entry left the profile, or now names an `ownedBy` owner (a program whose own service took over), is ended, so its launcher starts the program no more, and unregistered; a program the launcher already started keeps running until it ends or the person stops it; `keepRunning: []` unregisters every one, and a profile without the key leaves them alone. No task the list did not mark is read or touched, except the ones an entry `replaces`.

On macOS and Linux an entry with a `start` is reported unsupported: agenv has no tested launchd agent or systemd user unit with a failure restart for it, so the person keeps it running with their own and names that owner in `ownedBy`. An `ownedBy` entry is checked on every platform.

`agenv save` keeps the declared entries as written and adds one entry for each marked `agenv-<id>` task the profile lacks, with the command its task runs and home paths written as `{HOME}`; it never makes an entry from any other scheduled task and runs no health command. `verify.ps1 -Mode Live` runs `scripts/keep-running-check.mjs`, which fails while an entry's task is missing or differs, a `health` does not answer, or a marked task outlives its entry.

`agenv run --routes` holds one lock per settings file under the state root, so it can be a `keepRunning` entry and still run once: a second copy, such as the logon task beside a hand-started one, exits with code 75 before it opens a port, a tunnel or a log line, and the task's failure restart starts it again each minute until the first copy ends.
