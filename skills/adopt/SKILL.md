---
name: adopt
description: "Set this computer up with an AI work environment somebody else published in agenv's catalog, and keep it current. Use when someone wants to pick or compare published environments, copy a creator's agent setup, see what one would install and which permissions it asks for, take or decline a newer revision, keep one setting their own, or stop following. Not for the person's own saved profile (load) or for starting one (init)."
metadata:
  short-description: Adopt and follow a published environment
---

# Adopt

A published environment is a list of tools, versions and settings its creator put in the catalog that ships inside `agenv`. The person chooses one, sees what it would do to this computer, and approves that exact plan.

## 1. Engine

Follow [Find the engine](https://github.com/LilMGenius/show-me-the-env/blob/main/references/install.md#find-the-engine) and use the command prefix whose help check exited 0 for every command below. Stop if none succeeds. The catalog comes with the engine, so an older `agenv` offers older revisions.

## 2. Choose

Run `agenv catalog --json`, which changes nothing. For each entry in `entries`, tell the person these facts.

- Who made it and for what work (`creator`, `label`, `intendedWorkflow`), and its license.
- Whether it was made for this platform (`runsHere`). When that is false, say so and do not go on to a preview unless the person still asks for one.
- Each tool with its version and its `support` on this platform. Only `verified` was proven on a clean machine. Name every tool that is `experimental`, `unverified` or `unsupported`.
- What it asks for (`permissions`). `elevate` means a step can need administrator rights, and `service` means a background task is registered.

The choice is the person's. Give the differences that matter for the work they described, and never pick by popularity.

## 3. Preview

Run `agenv adopt --profile <id> --json`. It changes nothing and exits 3 because it waits for approval. Show every line of `plan.actions`, the `permissions`, the resources in `preserved` that stay the person's own, and `plan.digest`. A line marked `blocked` will not run, so give its reason. Say that no rollback command exists and which existing settings the plan configures, so the person can back them up.

Never install a tool by hand to clear a blocked line. When `agenv` names a missing package manager, getting it is the person's step.

## 4. Apply

Run `agenv adopt --profile <id> --approve <digest> --json` only after the person has seen that plan and said yes to it. If it exits 3 again, the plan changed and nothing was written. Show the new plan and ask again, and never pass a digest they have not seen.

Report each entry in `results`. Exit 0 with an `adoption` record means the environment is adopted. Any other exit means part of the plan did not land. The parts marked `changed` stay in place, and with no earlier adoption `adoption` is null, so `agenv follow` answers that the environment is not adopted here. Settle the reasons `results` gives and preview again.

A blocked `hook-repair` line means the environment was made with a newer `agenv` than this one. Update `agenv` itself, since hook repair ships inside it.

## 5. Keep current

A new revision arrives with a new release of `agenv`, so check that the engine is current first. Then run `agenv follow --profile <id>`.

| What it answers | What to do |
| --- | --- |
| Exit 0, on the current revision | Nothing to do. |
| Exit 3, a newer revision with what it adds, drops and asks for | Show the difference and the plan. After a yes, run `agenv follow --profile <id> --approve <digest>`. |
| Exit 4 or a line blocked as a conflict | The person changed that setting after adopting it. Offer `agenv follow --profile <id> --keep <resource>` with the resource the line names, or setting it back themselves. |
| Exit 2, not adopted here | Go back to the preview. |

`--stop` ends following and leaves everything installed. `--policy compatible-auto` makes a later `agenv follow` apply an update by itself when it asks for no new tool or permission. Set it only when the person asks for that, and tell them what it does. The default is `review`.

Catalog revisions carry no tags. When someone asks for the dated versions of a profile they keep in Git, that is `agenv tags list --data-root <dir>` ([profile tags](https://github.com/LilMGenius/show-me-the-env/blob/main/docs/TAGS.md)).

## Report

Name the environment and its revision, what changed, what did not and why, which permissions were used, and whether it is being followed. If a tool still fails after `agenv doctor` finds nothing wrong on this computer, `agenv:contribute` drafts a report with `--profile <id>`.
