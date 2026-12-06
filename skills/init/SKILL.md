---
name: init
description: "Start an agenv profile or see what this machine lacks: run agenv init, suggest tools per role and platform, and point to the one install route when the engine is missing."
metadata:
  short-description: Start an agenv profile
---

# Init

1. Check the engine with the `--help` invocation in `../../references/install.md` for the route in use. Use the same invocation for `init` and later commands. If no route works, stop and follow that install reference.
2. Without a profile, run `agenv init --json`. It changes nothing and lists the prerequisites this machine lacks. Add `--role terminal,session` to get a suggestion per role for this platform. A role agenv cannot install here is explained, and nothing is substituted for it.
3. To start a profile, run `agenv init --data-root <dir> --select <tool ids>`. It writes one manifest naming the selected tools at the versions this machine runs, and only when `<dir>` holds no manifest yet.
4. To start from a creator's recipe instead, run `agenv catalog` and then `agenv adopt --profile <id>`. Adopting changes nothing until the person approves the printed digest.

Report what agenv printed. Never install a tool by hand in place of a planned action.
