# What a load says of the machine

Owner of the `check` every `agenv load` reports: when this machine matches the profile, and what keeps it from matching. [`src/load-check.mjs`](../src/load-check.mjs) sorts the findings and [`src/commands/load-plan.mjs`](../src/commands/load-plan.mjs) reads the machine. The CLI's text, its `--json` and `agenv ui` all carry the same `check`.

A full Windows load also previews the [old paths of moved personal folders](WINDOWS-SETTINGS.md#personal-folders). It names any path it must leave in place under the same `check.differs` used for blocked changes.

A preview reads the machine once. After an approved load that ran at least one change, load reads and plans the same scope again with the same readers and planner, on the PATH a new terminal gets, and reports that second reading. Its `lists` counts come from it too. `plan` stays the plan that was approved.

`check.matches` is true only when every part below is empty.

| Part of `check` | What it names | Exit code it asks for |
| --- | --- | --- |
| `differs` | A change the profile still needs, with the reason when it is blocked. In a preview these are the plan's own changes. | After a load, how that change ended or why it is blocked, otherwise 5 |
| `unread` | A list, tool or skill repository that could not be read, with the reason, so nothing is claimed of it | 5 |
| `missing` | A file, folder or signing record the profile requires and its checkout does not hold. An `optional` entry is not named. | 5 |
| `unsupported` | A listed [Windows setting](LISTS.md#windows-settings) this machine cannot take, such as a feature its edition lacks, with the reason. It is no change, so no plan holds it. | 5 |
| `separate` | A section the profile asks for that load leaves to a script of its own and that script does not find in place: `ignoredSync` ([ignored files](IGNORED.md)). The reason is what the script's read-only check found, with the command that applies it. Read on Windows, where those tasks exist, and never under `--scope`. | none after a load, 3 for a preview with nothing to change |
| `restart` | What is turned on and starts only after a Windows restart. `restartNeeded` names the ones this load turned on. | none after a load, 3 for a preview with nothing to change |
| `leftOut` | A change `--pick` or `--defer` left for a later load | none |

- The command ends with the most severe code among its steps and these parts, in the order 130, 5, 4, 3, 0. A load whose steps all worked can therefore end with 5 and status `failed` when the second reading finds a difference.
- An incomplete profile still restores what it holds. A preview with nothing to change and something missing or unread is `failed` with exit code 5. One whose only gap is a setting this machine cannot take is `unsupported` with exit code 5, one that only leaves such a command to run is `needs-command` with exit code 3, and one that only waits for a restart is `needs-restart` with exit code 3. None of them says the machine matches.
- With `--pick`, only the picked changes decide the exit code. The rest is still named.
- A cancelled load, or one whose second reading failed, names `this machine` under `unread`.
- `coverage` counts the missing sources, optional ones included, and the entries left out as protected or by the machine's role. It holds no path.
- `log` is the file the run wrote its steps to, one JSON line each, and `logError` says why that file is incomplete.

[`test/load-check.test.mjs`](../test/load-check.test.mjs) checks these rules on stand-ins for Windows and the tools. No load on another real machine has reported a `check` yet.
