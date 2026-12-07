# agenv README runs

## Window

Request: open `agenv ui` on an empty example profile and show the default **This machine** view. The [capture](window.jpg) was taken on Windows using an invented profile. [Capture metadata](window.json) records its SHA-256, the default secrets setting and elapsed wall time from server start through browser capture and shutdown. The [release-docs QA case](../test/cases/release-docs.mjs) checks the running view against it and can regenerate the image. The run used no paid services.

## One setting, two homes

Request: version one synthetic Codex setting, `model = "sample"`, and restore it into a second user home. The experiment compares the [agenv CLI](../bin/agenv.mjs) with plain Git plus a file copy. Run `node tools/readme-restore.mjs` from the checkout with Node, dependencies and Git installed. The [measurement script](../tools/readme-restore.mjs) uses disposable homes, no network remotes and no paid services. Timers include capture, local Git transfer and restore, not fixture setup or operator time.

- agenv: save preview exited 3, approval wrote into the profile, and Git transferred the profile. Load preview exited 3 and the destination file was still absent. Applying the plan produced `model = "sample"` followed by a newline.
- Git and a file copy: Git tracked the settings file and cloned the repository, then a copy wrote the destination file directly. Its bytes matched the agenv result. Git tracks these files without agenv, but this copy provides no restore plan.

Recorded on Windows with Node v26.10.0, using the v0.105.11 checkout. The [README comparison](../README.md#agenv-or-git-by-hand) shows the wall times from this single run.
