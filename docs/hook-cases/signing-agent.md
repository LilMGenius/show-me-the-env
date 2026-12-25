# Signing agent

How the gpg-agent that commits are signed with outlives the sessions that sign. [docs/HOOK-CASES.md](../HOOK-CASES.md) maps the case to its runtime and test.

## CASE-55: the gpg-agent that held the signing passphrase ended with the session whose commit had started it
- **Symptom**: a commit that waits for a passphrase a person already typed that day, three times on 2026-12-25: after a restart of the PC, at 18:29 with no record of which session ended, and at 19:40 within a minute of two sessions being closed.
- **Cause**: gpg starts its agent at the first signature, and the agent holds the passphrase. Codex 0.180.0 on Windows puts each MCP server in a job object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` and no breakaway, so an agent first started by a commit through LazyCodex's `git_bash` stays in that job although it left its parent. The job ends it, and the process tree has no part in that.
- **Measured** the same day with a throwaway key in a scratch home and real `codex exec` sessions. Started through `git_bash`, the agent ended 0.04 s after the session ended by itself (exit code 1), when the session was killed (exit code 0, which is the closed job: the killing tool gives -1), and when only the `git_bash` server was lost and the session went on (exit code 1). Started through Codex's own shell tool it survived the first two, since that job allows breakaway. Started outside, it survived all three.
- **Fix**: `agenv-hook-watch` starts keyboxd, where the home uses it, and gpg-agent through Windows itself when no agent runs for the home git signs with. That is a job nothing ends before sign-out. The watcher looks twice a second whether the agent it knows still runs. It never ends one, never asks for the passphrase and never sees it.
- **After a restart**: the watch task starts at sign-in, in the same second on 2026-12-25, and in three runs the agent ran 1.8 to 4.4 s after the watcher began. A session that signs before that still starts the agent inside itself.
- **Report**: `agenv hooks status` ends with one line that says whether the agent runs outside every session or names the process that holds its job.
- **Weighed and left**: ending an agent that runs inside a session would lose the passphrase at once and not later. Keeping the passphrase to preset it would store it.
- **Not covered**: an agent that is killed loses the passphrase, and in three runs the next one ran 6 to 10 s later. A commit in that time starts the agent inside its own session again. Other platforms have no job objects, and there nothing is started or reported.
