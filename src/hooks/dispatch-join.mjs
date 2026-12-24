// Joins the answers of several hooks into the one answer Codex reads, by the rules Codex 0.180.0 applies to hooks it runs
// itself (codex-rs/hooks/src/events/*.rs): any deny wins with the first reason in declared order, the last finished rewrite
// counts only when nothing blocks, every context is kept, and a stop beats a block.
// One rule is stricter than Codex's: a guard that fails to answer blocks the call, where Codex lets it through.

const BLOCKS_BY_DECISION = new Set(['PostToolUse', 'UserPromptSubmit', 'Stop', 'SubagentStop']);
const PLAIN_TEXT_IS_CONTEXT = new Set(['SessionStart', 'SubagentStart', 'UserPromptSubmit']);
const TAKES_CONTEXT = new Set([...PLAIN_TEXT_IS_CONTEXT, 'PreToolUse', 'PostToolUse']);

const words = (text) => (typeof text === 'string' && text.trim() ? text.trim() : undefined);
const together = (texts) => texts.filter(Boolean).join('\n\n') || undefined;

function parse(stdout) {
  try {
    const value = JSON.parse(stdout);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// What one hook said: { failure } when it gave no usable answer, else any of context, block, allow, stop, rewrite, message.
export function readAnswer(event, { code, stdout = '', stderr = '', error }) {
  if (error) return { failure: error };
  if (code === 2) return words(stderr) ? { block: words(stderr) } : { failure: 'exited with code 2 without a reason' };
  if (code !== 0) return { failure: 'exited with code ' + code };
  const text = words(stdout);
  if (!text) return {};
  const said = parse(text);
  if (!said) {
    if (/^[{[]/.test(text) || event === 'Stop' || event === 'SubagentStop') return { failure: 'answered with unreadable JSON' };
    return PLAIN_TEXT_IS_CONTEXT.has(event) ? { context: text } : {};
  }
  const own = said.hookSpecificOutput ?? {};
  const answer = { context: words(own.additionalContext), message: words(said.systemMessage) };
  if (said.continue === false) return { ...answer, stop: true, stopReason: words(said.stopReason), feedback: words(said.reason) };
  if (event === 'PermissionRequest') {
    if (own.decision?.behavior === 'deny') answer.block = words(own.decision.message) ?? 'denied';
    if (own.decision?.behavior === 'allow') answer.allow = true;
    return answer;
  }
  const denied = event === 'PreToolUse' && own.permissionDecision === 'deny';
  if (denied || said.decision === 'block') {
    const reason = words(denied ? own.permissionDecisionReason : said.reason);
    if (!reason) return { ...answer, failure: 'blocked without a reason' };
    answer.block = reason;
  } else if (event === 'PreToolUse' && own.updatedInput !== undefined) answer.rewrite = own.updatedInput;
  return answer;
}

// results: { name, guard, finished, code, stdout, stderr, error }, in declared order.
export function joinAnswers(event, results) {
  const answers = results.map((result) => ({ ...result, ...readAnswer(event, result) }));
  const failures = answers.filter((a) => a.failure).map(({ name, guard, failure }) => ({ name, guard: Boolean(guard), failure }));
  for (const a of answers) if (a.failure && a.guard) a.block = 'The guard "' + a.name + '" gave no answer (' + a.failure + '), so this call is refused. Try it again.';

  const output = {};
  const own = { hookEventName: event };
  const context = TAKES_CONTEXT.has(event) ? together(answers.map((a) => a.context)) : undefined;
  if (context) own.additionalContext = context;
  const message = together([...answers.map((a) => a.message), ...failures.map((f) => 'hook "' + f.name + '" ' + f.failure)]);
  if (message) output.systemMessage = message;

  const blocks = answers.map((a) => a.block).filter(Boolean);
  const stop = answers.find((a) => a.stop);
  if (stop) {
    output.continue = false;
    const reason = answers.find((a) => a.stopReason)?.stopReason;
    if (reason) output.stopReason = reason;
    const feedback = event === 'PostToolUse' && together(answers.map((a) => a.feedback ?? a.block));
    if (feedback) output.reason = feedback;
  } else if (event === 'PermissionRequest') {
    if (blocks.length) own.decision = { behavior: 'deny', message: blocks[0] };
    else if (answers.some((a) => a.allow)) own.decision = { behavior: 'allow' };
  } else if (event === 'PreToolUse') {
    const rewrites = answers.filter((a) => a.rewrite !== undefined).sort((a, b) => (a.finished ?? 0) - (b.finished ?? 0));
    if (blocks.length) Object.assign(own, { permissionDecision: 'deny', permissionDecisionReason: blocks[0] });
    else if (rewrites.length) Object.assign(own, { permissionDecision: 'allow', updatedInput: rewrites.at(-1).rewrite });
  } else if (blocks.length && BLOCKS_BY_DECISION.has(event)) {
    output.decision = 'block';
    output.reason = together(blocks);
  }
  if (Object.keys(own).length > 1) output.hookSpecificOutput = own;
  return { output, failures };
}
