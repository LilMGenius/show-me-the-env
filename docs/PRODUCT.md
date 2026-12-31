# Product direction

Owner of who show-me-the-env serves first, the journeys it must pass, the rules every action and release keeps, how a profile earns trust, how a contribution is routed, the order programs are supported in, and how growth is read. Planned work and milestones are in the [roadmap](./ROADMAP.md), the restore procedure in the [contract](./CONTRACT.md). This page sets direction and the bar implementation must meet; it declares no support complete, which [references/support.md](../references/support.md) records per tool, operation and platform.

## What it is for

show-me-the-env lets a person pick an AI work environment someone else has tested and refined, reproduce it on their own computer and keep it current. A person chooses whose environment to use the way one follows an expert's portfolio, so sharing environments is the center of the product, not a gallery attached to an installer. What is copied is the combination of settings and tools, never the creator's judgment or work output. Market demand is a hypothesis still to test; the aim for now is useful adoption and open-source reach rather than revenue.

Validation starts with the maintainers' own omo environments, then widens to people without a development background starting from an empty Windows or macOS machine, developers who work across several machines, and people who teach AI-assisted work (AX educators).

## Journeys

In the order a person meets them:

| Entry | What the person gets | Done when |
| --- | --- | --- |
| `init` | Suggested programs, and the chosen ones installed, with no profile yet | the chosen commands work from the person's own launch path |
| `save` | The intended changes kept in a form they can reuse | a consistent snapshot that notices files changing during the save |
| `load` | Only the difference between the chosen profile and this machine applied | missing prerequisites are resolved too, and a rerun ends with no needless change |
| `adopt` and `follow` | A chosen revision adopted, or later revisions reviewed | what is overwritten locally, how following stops and what can be undone are stated |

An empty machine is assumed to have no Git, Node, PowerShell 7 or agent installed. The programs to suggest by platform and role are tmux, Ghostty, PowerShell 7, Git, Node, VS Code, Claude Code and Codex CLI; [adapters/recommendations.json](../adapters/recommendations.json) holds what agenv suggests today. tmux and Ghostty are not substitutes for each other, and bootstrap never asks first for a runtime it is about to install.

PATH checks tell apart the stored user and system values, what a process inherited, shims, command name conflicts and the terminal's parent process. A run where only a child of the modified parent succeeded is not done: the real command runs in a new user terminal, and the existing PATH and other open sessions are kept.

## Actions and distribution

Every entry point calls the same inspect, plan, apply and verify. The same profile and the same relevant machine state give the same plan. A latest upstream version is pinned by version and digest before it is applied. No skill, npx route, native install or desktop button owns an install method of its own. [The rules every feature keeps](../references/architecture.md#rules-every-feature-keeps) names the module and the test behind each rule that has one.

From what it is built with, to how it ships, to what it never does:

- Existing Node and OS scripts are reused behind a small dispatcher. Known routine work uses no language model. Only an unfamiliar diagnosis goes to an agent the person chose explicitly, after they are told its permissions and token cost.
- A person without Node gets a native download that needs no checkout, and a person who has Node may use npx. The native build is a Node single executable chosen on clean-host measurements ([architecture decisions](../references/architecture.md)). A build that needs no compiler on the person's machine still depends on the OS, the architecture and dynamic libraries.
- A rewrite in Rust is chosen only after measuring size, launch, distribution, the desktop need and behavioural parity; Go is an alternative to it, not a further porting step. The measurement so far kept Node.
- A dependency's license is checked before it is bundled or vendored.
- An action declares its typed inputs, structured output, exit status, permissions, preconditions and postconditions, the resources it reads and writes, and who owns what it installs. State is checked again right before apply, and a bounded journal is kept. Undo is supported per operation and does not reach sign-ins or arbitrary upstream installs.
- Scheduled tasks and shortcuts point at a stable entry point the product owns, never at a versioned cache. The path the next run takes and the process running now are verified separately. Development source links, and settings and services the product does not own, are kept.
- Install, command run, endpoint connection, sign-in and real inference success are recorded as separate states. Sign-in stays under the person's control, and paid inference needs its own consent. No proxy or tool the profile did not choose is forced on the machine.
- There is no administrator GUI, no blanket loosening of the execution policy, no unverified download, and no plugin or telemetry that turns itself on unannounced. The desktop window and the skills are interfaces over the same actions.

## Speed and verification

Fast `init`, `save` and `load` are a feature and a go-to-market criterion. Independent work runs in parallel along its dependency graph, while PATH and settings commits, package manager locks and service activation run one at a time per contended resource. Machine and network capacity bound the parallel width. Downloads, independent checks and hashing overlap as soon as their prerequisites hold.

A content-addressed cache and incremental apply keep a shared dependency from being processed twice, and work already satisfied is still verified. A file that changes during `save` is retried or reported as a conflict, and `load` stages each resource before swapping it in. On a small profile the scheduler's own cost is compared with a serial run; the clean-guest journeys measured so far keep `--jobs` at 1 by default ([journey timings](../references/architecture.md#journey-timings)).

From what is measured to what it means for the person:

| Measured stretch | What each record holds |
| --- | --- |
| Install on an empty machine, restore with a warm cache, adopt settings only, a no-op rerun | wall time of each whole command, time per action, the critical path |
| Run conditions | OS, hardware, network, profile revision and size, downloaded bytes, cache state, number of repeats |
| What the person got | first success, manual steps, recovery success rate, settings kept after an update, repeat adoption, failures with their denominator |

The aim is a hands-off reproduction in a few seconds. Download, sign-in and consent time count in the whole journey and are also shown on their own. p50 and p95 are published with an adequate sample, and a fast stretch is never advertised as the whole install time. Success on the creator's machine, on a clean host and for an independent person are three different verifications.

QA covers the normal flow and also a PATH failure, a state change, a digest mismatch, an interrupted install, a refused permission, a stale scheduled target, a needed sign-in, source links, two actions contending for one resource, a change during `save`, a malicious profile hook and a contribution payload carrying credentials. Serial and parallel runs must reach the same result. Offline verification is kept apart from network, sign-in and inference verification, and no user credential is overwritten.

Dogfooding on another project set these regression conditions for installing and applying a profile; that project does not need to call agenv at run time.

| Boundary | Regression condition |
| --- | --- |
| Clean host | POSIX entry scripts keep their executable bit and `.gitattributes` keeps them LF. A background install works without a login shell's PATH, Node or git |
| Partial failure | A link macOS cannot read is skipped and reported. A conflicting user folder is never overwritten |
| What can come over | A skill with no public source is shown apart from what can be installed. A connector that needs a sign-in is shown by name only, and connecting it is left to the person |
| Adopt and apply | Adoption, per person, is kept apart from applying, per device. A device connected later can still receive the settings adopted |

## Profiles and trust

A profile starts as versioned declarative data and pull requests. Search or reactions added later never store a second copy of the profile source. Existing repository and review features come first, and no account or social backend is built ahead of need.

Adopting one revision is kept apart from following later ones. Following shows each change with its compatibility evidence, and applying one automatically needs an explicit policy. An earlier adoption grants no new permission or execution hook. Local changes are kept, and following can be stopped or rolled back.

A profile names its creator, what it was built from, its purpose, OS, pinned revision, dependencies, license and permissions. A profile its creator made, one its creator approved and a community imitation are told apart. A public recipe is extracted by allowlist and carries no credential, session, private endpoint or personal path from a private save.

From the weakest signal to the strongest:

| Signal | What it means | What it cannot stand in for |
| --- | --- | --- |
| Usage history, such as Tokscale's | model use and activity | skill or results |
| Stars and hearts | interest and popularity | security or compatibility |
| Creator confirmation | who made or approved it | that it runs |
| Verified badge | a success bound to a revision, OS, tool versions, scenario and observation date | success after later changes |

A change to a related dependency or to the profile voids the verification it touched. Unresolved failures and a deprecated state are shown. A repository's stars are never counted as votes for one profile in it. Tokscale is a reference point that draws interest by showing usage history; show-me-the-env is the route to adopting the environment behind it. Public profile links their creators consented to come first, and no collector is rebuilt. A real API or embed integration waits until its support terms are confirmed. Popularity, follows and stars exempt nothing from review and approve no partnership.

## Contributions

A profile pull request that combines supported features is kept apart from an adapter pull request that adds a tool or behaviour. The skills and the CLI share one path: inventory, the support list and the gap, local error or product gap, a search for duplicates, the smallest fix, verification, private data removed and a preview, then submission once approved. [`agenv:contribute`](../skills/contribute/SKILL.md) runs it.

The diagnosis split and evidence discipline of LazyCodex's doctor, report and contribute skills are the reference; their target repositories and generated-file rules are not copied. A local error is repaired on the machine, a show-me-the-env gap comes to this product, and an upstream defect goes to its owner. Without a verified implementation, a request or issue draft is made instead of a token pull request. Known schema work is handled deterministically, and an agent writes only an unfamiliar adapter, when the person chooses one. An install list is never uploaded unannounced, and CI for an outside pull request gets no secret and no privileged run.

## Support order

| Stage | Programs | Passes when |
| --- | --- | --- |
| Empty machine | the suggested programs in Journeys | they work from a new user's launch path with no development runtime installed first |
| The maintainers' daily tools | Codex, Claude Code, CLIProxyAPI, OpenCodex, LazyCodex, the Windows hook repair | real paths and ownership confirmed; an update, a restart and a no-op rerun pass |
| More development tools | Cursor CLI and desktop app, the Codex and Claude desktop apps, Grok Build | the CLI and the desktop app are verified separately |
| Agent ecosystem | OpenClaw, Hermes, gajae-code (gjc) | runtime, service, sign-in and removal ownership and the official install route confirmed |

The support table separates verified, experimental and unsupported per tool, OS and operation. Success under WSL does not count as success on native Windows, and a name in the manifest alone does not make a program supported.

## Growth

The hypothesis runs from interest in a creator, to a work problem the person shares, to a reusable environment, a first success, and then sharing and contributing. The unit people share is a profile page with its purpose, a measured install demo and an adopt button. It starts with the maintainers' own omo setup and widens to creators who consent. Channel cases seen for other products are examples, not causal evidence.

Anyone introducing the product gets a short, accurate explanation so the technical meaning is not turned around. Team and paid relationships are disclosed where they matter, and no independent recommendation is staged. An endorsement from a person or profile such as ECC or gstack, and any award or growth claim, stay out of promotion until their evidence is confirmed. The [roadmap](./ROADMAP.md#how-adoption-will-be-counted) owns how adoption is counted.

A lesson from another product is not assumed to carry over; it becomes a verification this product reproduces. Paid infrastructure, a signing certificate and the inference budget are each decided on their own.
