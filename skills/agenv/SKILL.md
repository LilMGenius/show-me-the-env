---
name: agenv
description: "Start here when you are new to agenv or are unsure which step comes next. agenv sets a computer up with an AI work environment somebody published, and saves and restores a person's own in a versioned profile. Names the agenv skill or command for each job, checking what is wrong on this computer included."
---

# Agenv

Agenv sets up a working machine from one of two sources. A published environment comes from the catalog inside `agenv`. A person's own environment comes from a profile, a versioned directory they own that holds their agent tools and settings. The application checkout is not a profile.

Someone with no setup to copy starts at `agenv:adopt`. For a first backup, start with `agenv:init`, then use `agenv:save` on the source machine. If a profile exists already, start at `agenv:load`, and do not initialize a second one.

The rows run from getting an environment to looking after it. Take the first one that matches.

| When | Skill | Result |
| --- | --- | --- |
| Someone wants an environment another person published, or a newer revision of it | `agenv:adopt` | A comparison, a plan and, after approval, the adopted environment |
| No profile yet, or unsure what the source machine is missing | `agenv:init` | A gap report or a new profile manifest |
| The source machine has an environment worth keeping | `agenv:save` | A preview and, when authorized, a saved profile |
| Another working machine should match an existing profile | `agenv:load` | A restore preview and, after approval, the restored environment |
| Files or agent session history should survive a machine move or a reinstall | `agenv:backup` | A verified offline bundle |
| Such a bundle is here and its contents should go back | `agenv:restore` | The files and sessions in this account's own folders |
| Installed tools or plugins are due for an upgrade | `agenv:update` | An audit or an update of the selected maintenance scope |
| A spare machine should take jobs, or a job should run on one (`agenv machine`, `agenv run`) | `agenv:attach` | A runner that holds no sign-in, and a receipt for each job |
| Plugin hooks fail on Windows (`agenv hooks`) | `agenv:patch` | Diagnosed and repaired Windows plugin hooks |
| A product gap remains after local triage, or an adapter change is ready to propose | `agenv:contribute` | A local issue or pull request draft that stays local until approved |

Hand off to the skill in that row. Each skill owns its procedure and approvals. If the selected skill is not installed, name it and point to [the install reference](https://github.com/LilMGenius/show-me-the-env/blob/main/references/install.md) rather than improvising its procedure. For an unfamiliar request, state which machine and profile the chosen step acts on before proceeding.

These jobs need one command and no skill of their own. The guide linked in a row owns what the command writes and how it is approved.

| When | Command |
| --- | --- |
| Something on this computer does not work, or it is unclear what is installed | `agenv doctor`, which changes nothing. Add `--gaps` for tools outside the profile and `--readiness` for sign-ins. Settle what it finds here before `agenv:contribute`. |
| The person wants to see and approve changes on a screen | `agenv ui` in the browser, or `agenv desktop` in its own window where that is installed. Both show the same page. |
| A package, PATH folder or skill source should join or leave the profile | `agenv lists add <key> <item>` or `agenv lists remove <key> <item>` ([profile lists](https://github.com/LilMGenius/show-me-the-env/blob/main/docs/LISTS.md)) |
| Automation needs a password only a person knows, such as the passphrase of a commit signing key | `agenv secret set <name> --caller <program> --what <whose password> --why <reason>`, which asks in a window and keeps it for this account on this computer ([secrets](https://github.com/LilMGenius/show-me-the-env/blob/main/docs/SECRETS.md)) |
| Notes, ledgers and evidence Git ignores should travel with the profile | `agenv ignored` ([ignored files](https://github.com/LilMGenius/show-me-the-env/blob/main/docs/IGNORED.md)) |
| An earlier state of the person's profile is needed by date | `agenv tags list` ([profile tags](https://github.com/LilMGenius/show-me-the-env/blob/main/docs/TAGS.md)) |
