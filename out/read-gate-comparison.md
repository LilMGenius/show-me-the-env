# Narrow read triggers: replay plan and scorecard

This is a candidate instruction change, not a router change or a replay result. Each gate controls when to load a rule, not whether to obey it.

## Candidate: replace the three router triggers

| Rule | Read trigger | Do not read solely because… |
| --- | --- | --- |
| Commit | Read before the first decision that depends on commit policy: preparing the commit message or commit split, making or amending a commit, or reviewing explicit commit compliance. | The task is in Git, inspects a diff, edits files, or might eventually lead to a commit. |
| Report | Read before work that depends on a required report's evidence or format, or before drafting/reviewing that report if nothing earlier depends on it. Applies when the task requires a formal report, handoff, or explicitly governed final response. | The assistant will send an ordinary answer or progress comment with no applicable reporting rule. |
| TODO | Read before consulting a persistent ledger to decide ownership, scope, state, or a next step, or before proposing, making, or auditing an entry or state change. | The assistant keeps a temporary checklist, sees a `TODO` comment, or recommends follow-up in an ordinary reply. |

Evaluate the gates independently on intake and again when a new obligation or action appears. Read a matching rule before the first dependent action, then reuse it. An intake requirement counts even if the action is later; if a mandatory handoff requires evidence during work, read the report rule before collecting it. If applicability is unclear and the next action could be governed, read before acting. Explicit file-read instructions override these gates. Leave all other routes, rule bodies, and safety/authorization checks unchanged. A gate miss cannot waive an obligation.

Before replay, dry-check a read-only diff and ordinary reply (none); a commit-only request, formal report requiring early evidence, and ledger-based scope decision (one each); an internal checklist (no TODO read); and a late, required commit plus handoff plus ledger close (all three read before their dependent actions). These are trigger checks, not substitutes for original tasks or judge outcomes.

## Matched replay

1. Obtain the original task corpus and repeat manifest, original full-instructions and router snapshots, original scorer/rubric and verdicts for both repeats of the rescore, and original runnable command, pinned revisions, and invocation/read/usage traces. Verify the old counter definitions against those traces. If any required input is missing, stop before calling a replay comparable.
2. Re-run the original full-instructions reference and unchanged router control under the same conditions as the candidate. Pair by task and repeat; hold the task text, model/build, harness, tools, budgets, workspace snapshot, judge, and repetitions fixed. Reset session/workspace state per run. Match and log cache setup (including priming and timing); balance arm order where the original setup allows it. If cache setup cannot be matched, mark cache comparisons non-comparable. Candidate replaces only the three triggers. The judge sees the original task and recorded evidence, blinded to the arm where supported by the original procedure.
3. Record task ID, repeat, arm, revisions, cache setup, run ID, read paths/events, deduplicated request usage, and judge evidence references. Keep failures and missing data explicit; do not replace them with zeros or drop them selectively.

## Measurements per run

Use the original read counter for the historical comparison. Also record distinct principle files whose content was successfully loaded (canonical identity; include attached content separately from explicit reads) and content-read events (repeated reads count here); failed opens or filename-only listings are not content reads. Do not interpret an untraced injected file as zero.

Sum input usage across all original-scope model requests, counting each billed request once, not each stream event. With disjoint usage fields, total input is uncached input + cache creation input + cache-read input. If a provider supplies an inclusive total, use it directly; don't add cached tokens a second time. Record cache-read and cache-creation separately. Confirm which field the historical word “cache” denotes before comparing it. Keep judge usage separate from run usage unless the original counter includes it, in which case report both. Missing or ambiguous counters are unverified. Token counts are not dollar costs.

| Metric (mean per completed run; show paired sample count and failures) | Full instructions | Unchanged router | Candidate | Candidate − router |
| --- | --- | --- | --- | --- |
| Principle files read (original counter) | Pending | Pending | Pending | Pending |
| Total input tokens | Pending | Pending | Pending | Pending |
| Cache-read input tokens | Pending | Pending | Pending | Pending |
| Cache-creation input tokens | Pending | Pending | Pending | Pending |

Keep per-task/repeat rows underneath the summary, with evidence references. Report candidate − full instructions too; a win against the router is not necessarily a win against the full-instructions reference.

## Five obligations lost in both repeats of the rescore

Join the rescore's two repeat verdict sets on task ID and rubric obligation ID. Copy exactly the five original double-loss rows, including the applicability and pass condition from the original scorer; verify the intersection size rather than guessing labels or counting mentions. The first row below is identified by subject only; the original task and rubric IDs are still required. Slot numbers are not rubric IDs.

| Slot | Original task / rubric ID and obligation | Historical router (repeat 1 / 2, evidence) | Full / router / candidate, paired repeats | Verdict change and evidence |
| --- | --- | --- | --- | --- |
| O1 | Identify the owner of the client that would issue credentials; IDs pending | Loss / Loss reported; evidence pending | Not run | Pending |
| O2 | Pending original rubric | Pending | Not run | Pending |
| O3 | Pending original rubric | Pending | Not run | Pending |
| O4 | Pending original rubric | Pending | Not run | Pending |
| O5 | Pending original rubric | Pending | Not run | Pending |

Use the original judge and save a verdict and evidence reference for each applicable repeat, even if both arms still lose. Keep not applicable, missing evidence, and failure distinct. For O1, do not substitute naming a client or an operator for identifying that client's owner; do not open or disclose credentials to score it. Record whether each historical repeat loss persists, is recovered, or is inconclusive. Check the other originally scored obligations as well for new regressions.

A candidate is worth sending for an adoption decision only after paired data show fewer principle reads and lower total input than the unchanged router, with cache behavior reported and no new applicable obligation losses. List any remaining double losses separately; savings do not resolve them. Without verified original inputs, complete paired cost data, and five linked obligation outcomes, this stays a plan, not a completed experiment or an adoption decision.
