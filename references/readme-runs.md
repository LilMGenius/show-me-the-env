# agenv README runs

## Window

Request: open `agenv ui` on the [invented example profile](../test/fixtures/readme-profile.json) and show the screen it first opens on, 1440 pixels wide in light mode: **Load from profile** chosen, three files to apply, the profile's three scopes beside **Whole profile** with one of them refused, the Load plan with its digest, and the Approve button under the ledger's last row. The [capture](window.jpg) is the whole page, taken on Windows once the fonts, the images, the scopes and the plan had loaded. The profile was written into a folder outside any user home, and the machine name in the header is an invented one that the QA case puts in place of this computer's; nothing else on the screen is replaced.

[Capture metadata](window.json) records the image's SHA-256, the view, the width, the plan digest on the Approve button, what the screen showed, the command that produced it and the wall time: 2,684 milliseconds from server start through browser capture and shutdown. The [release-docs QA case](../test/cases/release-docs.mjs) opens the screen on that profile twice more, once from the engine it starts itself and once through the `agenv ui` command, and fails when either screen shows anything the metadata does not record; `--param write-screenshot=1` retakes the image and its metadata. The version and the clock time in the picture are those of the run. The run used no paid services.

## One setting, two homes

Request: version one synthetic Codex setting, `model = "sample"`, and restore it into a second user home. The experiment compares the [agenv CLI](../bin/agenv.mjs) with plain Git plus a file copy. Run `node tools/readme-restore.mjs` from the checkout with Node, dependencies and Git installed. The [measurement script](../tools/readme-restore.mjs) uses disposable homes, no network remotes and no paid services. Timers include capture, local Git transfer and restore, not fixture setup or operator time.

- agenv: save preview exited 3, approval wrote into the profile, and Git transferred the profile. Load preview exited 3 and the destination file was still absent. Applying the plan produced `model = "sample"` followed by a newline.
- Git and a file copy: Git tracked the settings file and cloned the repository, then a copy wrote the destination file directly. Its bytes matched the agenv result. Git tracks these files without agenv, but this copy provides no restore plan.

Recorded on Windows with Node v26.10.0. The [README comparison](../README.md#agenv-or-git-by-hand) shows the wall times from this single run.
