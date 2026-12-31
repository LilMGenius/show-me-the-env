# Architecture

How agenv is put together, the rules every feature keeps, and why its language, window and outside programs were chosen. Read it before adding a command, a manifest list, a way to carry files or an outside program. [Product direction](../docs/PRODUCT.md) owns who the product serves and the bar it must meet, and the [repository map](../AGENTS.md#repository-map) says which folder holds what.

## How one request runs

| Step | Where | What it leaves for the next step |
| --- | --- | --- |
| 1. Take the request | [bin/agenv.mjs](../bin/agenv.mjs) hands it to a function in `src/commands/`. The window calls the same functions through [src/ui/engine.mjs](../src/ui/engine.mjs), and a skill calls the CLI | the command, its options and the roots it acts on |
| 2. Read the profile and the machine | `src/profiles/` reads the profile, `adapters/` each tool, and one `src/list-*.mjs` module each list | what is wanted, what is there and what could not be read |
| 3. Plan | [src/planner.mjs](../src/planner.mjs) | the difference as actions with a digest that depends on nothing else |
| 4. Show it and wait | the command prints the plan, and `--approve <digest>` names it | a person's yes to exactly that plan |
| 5. Apply | [src/executor.mjs](../src/executor.mjs) reads each target again and holds its lock, and [src/runtime.mjs](../src/runtime.mjs) starts every process | a result per action and a copy of what was replaced |
| 6. Read again | [src/load-check.mjs](../src/load-check.mjs) compares the machine with the profile once more | what matches, what is left and what was never read |

## Rules every feature keeps

A rule here holds for each new command, list, route and platform, whoever adds it. The test beside it fails when the rule is broken. When a defect shows a missing rule, or a rule that only one route kept, the change that repairs it adds the row or the test, and looks for the same gap in every other route that does the same job.

| Rule | Held by | Test |
| --- | --- | --- |
| The CLI and the window give one plan, one digest and one result, and neither installs anything on its own | [src/ui/engine.mjs](../src/ui/engine.mjs) | [load check](../test/load-check.test.mjs), [window routes](../test/ui-server.test.mjs) |
| Nothing is written before its preview was approved, and a change in what was approved needs a new preview | [src/commands/load-plan.mjs](../src/commands/load-plan.mjs), [src/profiles/save.mjs](../src/profiles/save.mjs) | [load approval](../test/load-approval.test.mjs), [save](../test/save.test.mjs) |
| Whatever a profile can hold is both saved and loaded, or says why it is not | [src/profiles/sections.mjs](../src/profiles/sections.mjs) | [coverage gate](../test/lists.test.mjs) |
| What a machine can download or build again is never carried, by a save, a bundle, a bulk copy or the ignored-file store | [src/rebuildable.mjs](../src/rebuildable.mjs) | [save](../test/save.test.mjs), [bundle](../test/machines-transfer.test.mjs), [bulk copy](../test/machines-transfer-bulk.test.mjs), [ignored files](../test/ignored-scan.test.mjs) |
| A new machine starts with nothing, so a load brings the program or repository an item needs first, or names the step a person takes | [src/profiles/load.mjs](../src/profiles/load.mjs), [src/list-skill-repositories.mjs](../src/list-skill-repositories.mjs) | [prerequisites](../test/load-prerequisites.test.mjs), [skill repositories](../test/skill-repositories.test.mjs) |
| A product its maker replaced is not put on a new machine | [src/superseded.mjs](../src/superseded.mjs) | [superseded items](../test/superseded.test.mjs) |
| One program is installed once, whichever lists name it | [src/package-owners.mjs](../src/package-owners.mjs) | [package owners](../test/package-owners.test.mjs) |
| A command counts as there when a new terminal finds it | [src/platform/windows-path.mjs](../src/platform/windows-path.mjs) | [PATH](../test/windows-path.test.mjs), [doctor](../test/doctor-path.test.mjs) |
| A result claims only what was read. What was refused, unread or left out is named, never shown as empty or done | [src/load-check.mjs](../src/load-check.mjs) | [load check](../test/load-check.test.mjs) |
| A source file is removed only after its copy was proven to hold the same contents | [src/machines/transfer/contents.mjs](../src/machines/transfer/contents.mjs) | [bulk move](../test/machines-transfer-bulk.test.mjs), [retirement](../test/machines-transfer-restore.test.mjs) |
| Every command is reached from the entry skill, and no skill names a command that does not exist | [skills/agenv/SKILL.md](../skills/agenv/SKILL.md) | [skill routes](../scripts/skill-meta.test.mjs) |
| No value belongs to one person or machine | [src/portable.mjs](../src/portable.mjs) | [home paths](../test/portable.test.mjs), [openness](../test/openness-check.test.mjs) |
| No credential reaches a profile unasked, a journal or a printed line | [src/redact.mjs](../src/redact.mjs), [src/profiles/save-policy.mjs](../src/profiles/save-policy.mjs) | [saved secrets](../test/save-secrets.test.mjs), [journal](../test/recovery.test.mjs) |
| An outside program is chosen against what it would replace, with the times, the licence and what it cannot do written on this page | [Bulk copies on Windows](#bulk-copies-on-windows-robocopy-and-rclone) | read by a person |

The rest of this page gives the measured choices. The figures for the language and the window live in [packaging/architecture-decision.json](../packaging/architecture-decision.json) and [packaging/benchmark-decision.json](../packaging/benchmark-decision.json), each naming the clean guests, snapshots and report digests it came from. Rerun them with `node scripts/qa.mjs --case architecture-evidence --variant happy --live <guest>` and `--case performance`.

## Engine language: Node, shipped as a single executable

agenv's engine stays JavaScript on Node, shipped as one Node single executable (`scripts/build-native.mjs`) that needs no Node, Git or checkout on the machine. A Rust port was measured, not argued. A Rust binary doing the same launch check (`bench/native-floor`, every packaged file verified against its sha256) was compared with the shipped binary on both clean guests, 10 runs each:

| Guest | Measure | Node single executable | Rust floor |
| --- | --- | --- | --- |
| Ubuntu 24.04.5, 2 vCPU | warm launch (median) | 59 ms | 12 ms |
| Ubuntu 24.04.5, 2 vCPU | cold launch (median) | 116 ms | not applicable |
| Ubuntu 24.04.5, 2 vCPU | idle with the window server | 95 MB | 1.2 MB |
| Ubuntu 24.04.5, 2 vCPU | binary on disk | 145 MB | 0.4 MB |
| Windows 11 26300, 4 vCPU | warm launch (median) | 136 ms | 55 ms |
| Windows 11 26300, 4 vCPU | cold launch (median, p95) | 1361 ms, 7478 ms | not applicable |
| Windows 11 26300, 4 vCPU | idle with the window server | 69 MB | 10.5 MB |
| Windows 11 26300, 4 vCPU | binary on disk | 97 MB | 0.3 MB |

The Rust floor is faster and far smaller, but no requirement agenv has asks for either: a person runs agenv a few times a day, and a 136 ms launch is not a reported problem. A port would rewrite every adapter, the planner and the executor and need a second parity suite. The decision is to keep Node and revisit when a measured requirement is missed. Two facts carry forward to that day: a Rust build must link the C runtime statically on Windows (`+crt-static`), because a clean Windows has no VCRUNTIME140.dll and the default build printed nothing there; and the Windows cold launch (median 1.4 s, p95 7.5 s) is the payload extraction on first run, which is the first thing to fix before considering a port.

## Window: the browser now, Tauri v2 when a shell is built

The founder's order is the web frontend first, so agenv opens its window in the person's own browser (`agenv ui`) and no PC shell is built now. Two shells were measured loading the same running `agenv ui` page, so the choice is ready when one is scheduled:

| Guest | Measure | Electron 45 | Tauri 2.12 |
| --- | --- | --- | --- |
| Windows 11 26300 | on disk | 357 MB | 3.0 MB |
| Windows 11 26300 | start to page loaded (median, p95) | 371 ms, 8190 ms | 438 ms, 2010 ms |
| Windows 11 26300 | idle, whole process tree | 254 MB | 297 MB |
| Ubuntu 24.04.5 | on disk | 274 MB | not built |
| Ubuntu 24.04.5 | start to page loaded (median, p95) | 200 ms, 551 ms | not built |
| Ubuntu 24.04.5 | idle, whole process tree | 580 MB | not built |

Tauri's binary is a hundredth of Electron's and its slowest start is a quarter of Electron's, while memory and median start are close because both draw with a Chromium engine (WebView2 on Windows). Tauri v2 is therefore where a shell starts, with the Node engine as its sidecar. It was not measured on Linux, where it needs WebKitGTK development headers this build host lacks, so the Linux side of that choice stays open until a Linux Tauri build is measured on the Ubuntu guest.

## Journey timings

From [packaging/benchmark-decision.json](../packaging/benchmark-decision.json): a full init, save and load journey over a 24-file profile, 30 runs per cohort on each clean guest. Median on Ubuntu 24.04.5 (2 vCPU) was 2647 ms cold and 2988 ms warm; on Windows 11 (4 vCPU) 7968 ms cold and 6924 ms warm. Running four independent changes at once was not faster on every cohort, so `--jobs` stays 1 by default.

## Bulk copies on Windows: robocopy and rclone

The bulk copy and move of [`agenv machine transfer`](offline-transfer.md#copy-or-move-whole-folders-on-windows) run `robocopy`, which Windows brings, and then `rclone check`, which reads each file and its copy. FastCopy did both jobs before, picked during a real reinstall without a comparison. It was compared on 2026-12-31 and replaced.

Each row copied the same frozen tree of 22,733 files (696 MB) five times. The rows took turns, and the order rotated each round. Every figure is a median with the fastest and slowest run after it, and a row that proves contents ends when every file was compared.

| What ran | Between two drives | On one drive |
| --- | --- | --- |
| robocopy, then rclone (a copy) | 26.7 s (20.1 to 39.5) | 12.8 s (11.7 to 13.4) |
| robocopy writing past Windows' memory, then rclone (a move, before it removes a file) | 22.7 s (22.4 to 34.8) | 14.4 s (13.8 to 16.8) |
| FastCopy 5.12.1 with its verification (a copy) | 32.2 s (28.7 to 199.1) | 24.5 s (17.6 to 28.9) |
| robocopy alone | 3.8 s (3.5 to 4.0) | 9.1 s (7.7 to 10.6) |
| FastCopy alone | 16.5 s (14.6 to 22.1) | 14.6 s (11.8 to 17.8) |

On one drive the new pair was quicker in every round. Between two drives the ranges of the two proven copies overlap, so neither is called quicker there. A FastCopy move compared every file a second time before the source went, and its one timed run between the drives took 356 seconds.

The licence decides where the times do not. FastCopy is [free within a household](https://fastcopy.jp/help/fastcopy_eng.htm#license) and needs a paid [Pro licence](https://fastcopy.jp/pro/) for each PC of a workplace. robocopy comes with Windows, and rclone is free under the MIT licence.

The PC ran Windows 11 build 26200 with 24 processor threads, 63 GB of memory, two NTFS drives and real-time virus protection on. Other work kept its processor between 64 and 100 percent busy, which is why the rows took turns. One file of 4.3 GB was timed only without a comparison of contents and not in turns. FastCopy took 2.8 seconds there and robocopy 3.6.

Two other ways were run and dropped. `rclone copy` followed by the same check took 34.9 seconds between the drives in its one run. `rclone check --download`, which compares bytes instead of hashes, took 21.5 and 30.4 seconds where the hashes took 21.8 and 20.6.

What the pair cannot do, and what agenv does about it:

- rclone compares the main contents of a file. Alternate streams travel between NTFS drives without being compared.
- After a copy, Windows may answer the comparison from its memory. A move therefore writes past it, and the drive itself is read before a source file goes.
- robocopy reads its exclusions from a command line of at most 32,767 characters, and a job file only in the PC's own code page, so [`robocopy.mjs`](../src/machines/transfer/robocopy.mjs) splits a tree with many separate exclusions into several runs.
- rclone's list is exact about capitals and quotes a few characters, so [`contents.mjs`](../src/machines/transfer/contents.mjs) asks again about a copy that kept an older spelling.

Look at this choice again by 2027-01-14, or sooner when a tree of large files is timed in turns.

## How the numbers were taken

`bench/measure.mjs` runs on each guest after a restore from its base snapshot, under the pinned Node used only as the timer. Launch time is wall clock from process start to the first complete line of output (cold empties the extraction cache first). Memory is the resident set of the process and every descendant after 10 seconds idle (Windows working set, Linux RSS). Window start is from process start to the page's load event. On Windows the windows open in the guest's signed-in desktop session through an interactive scheduled task, because a remote session has no desktop; on Ubuntu they open under a virtual X display with Electron's setuid sandbox installed as its package would install it.
