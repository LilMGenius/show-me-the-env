---
name: agenv
description: "Start here when you are new to agenv or are unsure which step comes next. agenv saves a coding-agent environment in a versioned profile and restores it on another machine. Routes to init, save, load, update, attach, patch, and contribute when the task is known."
---

# Agenv

Agenv records a machine's agent tools and settings in a versioned profile directory you own. That directory is the input for setting up another working machine; the application checkout is not a profile.

For a first backup, start with `agenv:init`, then use `agenv:save` on the source machine. If you already have a profile and want to set up a working machine, start at `agenv:load`; there is no need to initialize a second profile.

| When | Skill | Result |
| --- | --- | --- |
| No profile yet, or unsure what the source machine is missing | `agenv:init` | A gap report or a new profile manifest |
| The source machine has an environment worth keeping | `agenv:save` | A preview and, when authorized, a saved profile |
| Another working machine should match an existing profile | `agenv:load` | A restore preview and, after approval, the restored environment |
| Installed tools or plugins are due for an upgrade | `agenv:update` | An audit or an update of the selected maintenance scope |
| A spare machine should take jobs rather than inherit your environment | `agenv:attach` | A runner, not a copy of the working profile |
| Plugin hooks fail on Windows | `agenv:patch` | Diagnosed and repaired Windows plugin hooks |
| A product gap remains after local triage, or an adapter change is ready to propose | `agenv:contribute` | A local issue or pull request draft that stays local until approved |

Choose the row that matches the person's goal and hand off to that skill, not the whole table. Each skill owns its procedure and approvals. If the selected skill is not installed, name it and point to [the install reference](https://github.com/LilMGenius/show-me-the-env/blob/main/references/install.md) rather than improvising its procedure. For an unfamiliar request, state which machine and profile the chosen step acts on before proceeding.
