import assert from 'node:assert/strict';
import test from 'node:test';
import { joinAnswers } from '../../src/hooks/dispatch-join.mjs';
import { directStart } from '../../src/hooks/dispatch-launch.mjs';

const said = (name, output, more = {}) => ({ name, code: 0, stdout: typeof output === 'string' ? output : JSON.stringify(output), stderr: '', ...more });
const deny = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
const rewrite = (command) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { command } } });
const context = (event, text) => ({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });

test('a deny from any hook wins, with the first reason in declared order, and drops every rewrite', () => {
  const { output } = joinAnswers('PreToolUse', [said('a', rewrite('x')), said('b', deny('first')), said('c', deny('second')), said('d', context('PreToolUse', 'note'))]);
  assert.deepEqual(output, { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'first', additionalContext: 'note' } });
});

test('exit code 2 with a reason on stderr blocks like a deny', () => {
  const { output } = joinAnswers('PreToolUse', [said('a', '', { code: 2, stderr: ' stop here \n' })]);
  assert.equal(output.hookSpecificOutput.permissionDecisionReason, 'stop here');
});

test('of two rewrites the hook that finished last wins', () => {
  const { output } = joinAnswers('PreToolUse', [said('a', rewrite('late'), { finished: 2 }), said('b', rewrite('early'), { finished: 1 })]);
  assert.equal(output.hookSpecificOutput.updatedInput.command, 'late');
});

for (const [what, answer] of Object.entries({
  'timed out': { error: 'timed out after 10 s' },
  'crashed': { code: 1, stderr: 'boom' },
  'answered broken JSON': { stdout: '{"hookSpecificOutput":' },
  'exited 2 without a reason': { code: 2 },
})) {
  test('a guard that ' + what + ' denies the call, and an adviser that did only reports it', () => {
    const guard = joinAnswers('PreToolUse', [said('worktree guard', '', { ...answer, guard: true })]);
    assert.equal(guard.output.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(guard.output.hookSpecificOutput.permissionDecisionReason, /worktree guard/);
    const adviser = joinAnswers('PreToolUse', [said('adviser', '', answer)]);
    assert.equal(adviser.output.hookSpecificOutput, undefined);
    assert.match(adviser.output.systemMessage, /adviser/);
    assert.equal(adviser.failures.length, 1);
  });
}

test('a permission request: one deny beats every allow, and a guard that failed denies', () => {
  const answer = (decision) => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
  const allow = answer({ behavior: 'allow' });
  assert.equal(joinAnswers('PermissionRequest', [said('a', allow)]).output.hookSpecificOutput.decision.behavior, 'allow');
  assert.deepEqual(joinAnswers('PermissionRequest', [said('a', allow), said('b', answer({ behavior: 'deny', message: 'no' }))]).output.hookSpecificOutput.decision, { behavior: 'deny', message: 'no' });
  assert.equal(joinAnswers('PermissionRequest', [said('a', allow), said('b', '', { error: 'timed out', guard: true })]).output.hookSpecificOutput.decision.behavior, 'deny');
});

test('contexts of a session start are all kept in declared order, plain text included', () => {
  const { output } = joinAnswers('SessionStart', [said('a', 'plain words'), said('b', context('SessionStart', 'structured')), said('c', '')]);
  assert.equal(output.hookSpecificOutput.additionalContext, 'plain words\n\nstructured');
});

test('stop: every block reason continues the turn, and a stop beats every block', () => {
  const block = (reason) => ({ decision: 'block', reason });
  assert.deepEqual(joinAnswers('Stop', [said('a', block('one')), said('b', block('two'))]).output, { decision: 'block', reason: 'one\n\ntwo' });
  assert.deepEqual(joinAnswers('Stop', [said('a', block('one')), said('b', { continue: false, stopReason: 'enough' })]).output, { continue: false, stopReason: 'enough' });
});

test('post tool use keeps feedback and context together', () => {
  const { output } = joinAnswers('PostToolUse', [said('a', { decision: 'block', reason: 'fix it' }), said('b', context('PostToolUse', 'rule'))]);
  assert.deepEqual(output, { decision: 'block', reason: 'fix it', hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'rule' } });
});

test('hooks with nothing to say answer an empty object', () => {
  assert.deepEqual(joinAnswers('PreToolUse', [said('a', ''), said('b', {})]), { output: {}, failures: [] });
});

const root = 'C:/cache/omo/1.0.0';
test('a node command starts node itself, with its quoted path and arguments', () => {
  assert.deepEqual(directStart('node "${PLUGIN_ROOT}/a b/cli.js" hook stop', { root, node: 'N' }), { file: 'N', args: [root + '/a b/cli.js', 'hook', 'stop'], direct: true });
});

test('omo\'s PowerShell dispatcher is skipped for the program it names', () => {
  const line = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoProfile -File "${PLUGIN_ROOT}\\components\\bootstrap\\scripts\\node-dispatch.ps1" components\\rules\\dist\\cli.js hook session-start';
  assert.deepEqual(directStart(line, { root, node: 'N' }), { file: 'N', args: [root + '/components/rules/dist/cli.js', 'hook', 'session-start'], direct: true });
});

test('a script in double quotes starts node itself, unless PowerShell would change what the quotes hold', () => {
  const script = "import('file:///C:/own/hook.mjs').then((m)=>m.main()).catch((e)=>console.error('own: '+e.message))";
  assert.deepEqual(directStart('node -e "' + script + '"', { root, node: 'N' }), { file: 'N', args: ['-e', script], direct: true });
  for (const held of ['console.log($HOME)', 'console.log(`x`)', 'console.log(\\"x\\")']) assert.equal(directStart('node -e "' + held + '"', { root, node: 'N' }).direct, false, held);
});

test('a dispatcher target outside the plugin and any line with shell syntax keep their shell', () => {
  const outside = 'powershell.exe -File "${PLUGIN_ROOT}\\components\\bootstrap\\scripts\\node-dispatch.ps1" ..\\evil.js';
  for (const line of [outside, 'node a.js | more', 'node a.js; node b.js', 'node $env:X', 'node a.js > out', 'python x.py']) assert.equal(directStart(line, { root, node: 'N' }).direct, false, line);
});
