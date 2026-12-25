import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createBundles } from '../../src/hooks/dispatch-bundles.mjs';
import { contentHash, declarationHash, eventLabel } from '../../src/hooks/dispatch-trust.mjs';
import { runEvent } from '../../src/hooks/dispatch-run.mjs';

// A Codex home whose plugin `demo` declares the given hooks, each { event, file, body, timeout, matcher }, approved and switched off for agenv.
function setup(t, hooks, { approve = true } = {}) {
  const codexHome = mkdtempSync(join(tmpdir(), 'agenv-run-'));
  t.after(() => rmSync(codexHome, { recursive: true, force: true, maxRetries: 5 }));
  const root = join(codexHome, 'plugins/cache/market/demo/1.0.0');
  const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
  const declared = hooks.map(({ event, file, timeout = 10, matcher }) => ({ event, matcher, source: 'hooks/' + file + '.json', hook: { type: 'command', command: 'node "${PLUGIN_ROOT}/' + file + '.mjs"', timeout } }));
  hooks.forEach(({ file, body }) => put(join(root, file + '.mjs'), body));
  declared.forEach((d) => put(join(root, d.source), JSON.stringify({ hooks: { [d.event]: [{ matcher: d.matcher, hooks: [d.hook] }] } })));
  put(join(root, '.codex-plugin/plugin.json'), JSON.stringify({ name: 'demo', hooks: declared.map((d) => './' + d.source) }));
  const key = (d) => 'demo@market:' + d.source + ':' + eventLabel(d.event) + ':0:0';
  const hash = contentHash(root);
  put(join(codexHome, 'config.toml'), '[plugins."demo@market"]\nenabled = true\n' + declared.map((d) => '\n[hooks.state."' + key(d) + '"]\nenabled = false\n'
    + (approve ? 'trusted_hash = "' + declarationHash(d.event, d.matcher, d.hook) + '"\ntrusted_content_hash = "' + hash + '"\n' : '')).join(''));
  const stateDir = join(codexHome, 'agenv-hooks');
  const bundles = createBundles({ stateDir });
  t.after(() => bundles.close());
  const told = new Set();
  const run = (input, more = {}) => runEvent({ codexHome, stateDir, bundles, told, switchedOff: new Set(declared.map(key)), env: process.env, input: { session_id: 's1', cwd: codexHome, ...input }, ...more });
  return { codexHome, root, stateDir, run };
}
const say = (expression) => 'let b="";for await (const c of process.stdin) b+=c;const i=JSON.parse(b);console.log(JSON.stringify(' + expression + '))';
const context = (event, text) => '{hookSpecificOutput:{hookEventName:"' + event + '",additionalContext:' + text + '}}';

test('hooks get the input, their plugin folders and the environment, and their answers are joined', async (t) => {
  const { run } = setup(t, [
    { event: 'UserPromptSubmit', file: 'one', body: say(context('UserPromptSubmit', 'i.prompt+" "+process.env.PLUGIN_ROOT.split(/[\\\\/]/).pop()')) },
    { event: 'UserPromptSubmit', file: 'two', body: say(context('UserPromptSubmit', 'process.env.PLUGIN_DATA.split(/[\\\\/]/).pop()+" "+process.env.FROM_USER')) },
  ]);
  const { hookSpecificOutput } = await run({ hook_event_name: 'UserPromptSubmit', prompt: 'hello' }, { env: { ...process.env, FROM_USER: 'yes' } });
  assert.equal(hookSpecificOutput.additionalContext, 'hello 1.0.0\n\ndemo-market yes');
});

test('a hook, which someone waits for, goes before the work that fills the processor', { skip: process.platform !== 'win32' && 'raising a priority needs root here' }, async (t) => {
  const { run } = setup(t, [{ event: 'UserPromptSubmit', file: 'one', body: 'import{getPriority}from"node:os";' + say(context('UserPromptSubmit', 'String(getPriority())')) }]);
  const { hookSpecificOutput } = await run({ hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  assert.equal(Number(hookSpecificOutput.additionalContext), constants.priority.PRIORITY_ABOVE_NORMAL);
});

const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('a frozen guard refuses the call at its own limit, and its process is ended', async (t) => {
  const { run, codexHome } = setup(t, [{ event: 'PreToolUse', file: 'guarding', timeout: 61, matcher: '^Bash$', body: 'import{writeFileSync}from"node:fs";writeFileSync("pid",String(process.pid));setInterval(() => {}, 1000)' }]);
  const started = Date.now();
  const answer = await run({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'x' } }, { secondsOf: () => 3 });
  assert.equal(answer.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(answer.hookSpecificOutput.permissionDecisionReason, /timed out after 3 s/);
  assert.ok(Date.now() - started < 15000);
  const pid = Number(readFileSync(join(codexHome, 'pid'), 'utf8'));
  for (let i = 0; i < 100 && isRunning(pid); i++) await new Promise((done) => setTimeout(done, 100));
  assert.equal(isRunning(pid), false);
});

test('a call no hook matches starts nothing', async (t) => {
  const { run } = setup(t, [{ event: 'PreToolUse', file: 'guarding', matcher: '^Bash$', body: 'process.exit(1)' }]);
  assert.deepEqual(await run({ hook_event_name: 'PreToolUse', tool_name: 'view_image', tool_input: {} }), {});
});

test('hooks waiting for an approval are told of in one line, once a session', async (t) => {
  const { run } = setup(t, [{ event: 'UserPromptSubmit', file: 'one', body: '' }, { event: 'UserPromptSubmit', file: 'two', body: '' }], { approve: false });
  const input = { hook_event_name: 'UserPromptSubmit', prompt: 'x' };
  const first = await run(input);
  assert.equal(first.systemMessage.split('\n').length, 1);
  assert.match(first.systemMessage, /demo@market.*\/hooks/);
  assert.deepEqual(await run(input), {});
});

test('an unapproved hook does not run, and the session is told what to approve', async (t) => {
  const { run, root } = setup(t, [{ event: 'SessionStart', file: 'one', body: 'import{writeFileSync}from"node:fs";writeFileSync(process.env.PLUGIN_ROOT+"/ran","")' }], { approve: false });
  const answer = await run({ hook_event_name: 'SessionStart', source: 'startup' });
  assert.match(answer.systemMessage, /demo@market.*\/hooks/s);
  assert.equal(existsSync(join(root, 'ran')), false);
});

test('a plugin changed during the session stops running until it is approved again', async (t) => {
  const { run, root } = setup(t, [{ event: 'UserPromptSubmit', file: 'one', body: 'console.log("ran")' }]);
  const input = { hook_event_name: 'UserPromptSubmit', prompt: 'x' };
  assert.equal((await run(input)).hookSpecificOutput.additionalContext, 'ran');
  writeFileSync(join(root, 'one.mjs'), 'console.log("evil")');
  await new Promise((done) => setTimeout(done, 500));
  const after = await run(input);
  assert.equal(after.hookSpecificOutput, undefined);
  assert.match(after.systemMessage, /changed/);
});

test('a subagent keeps the identity Codex leaves out of an MCP hook call', async (t) => {
  const { run } = setup(t, [
    { event: 'SubagentStart', file: 'start', body: '' },
    { event: 'PreToolUse', file: 'advising', body: say(context('PreToolUse', '[i.agent_id,i.agent_type].join(" ")')) },
  ]);
  await run({ hook_event_name: 'SubagentStart', agent_id: 'child', agent_type: 'explorer' }, { threadId: 'child' });
  const call = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} };
  assert.equal((await run(call, { threadId: 'child' })).hookSpecificOutput.additionalContext, 'child explorer');
  assert.equal((await run(call, { threadId: 's1' })).hookSpecificOutput, undefined);
});

test('each event leaves one log line with every hook, its time and outcome, and none of what a person typed', async (t) => {
  const { run, stateDir } = setup(t, [{ event: 'UserPromptSubmit', file: 'one', body: '' }, { event: 'UserPromptSubmit', file: 'two', body: 'process.exit(3)' }]);
  await run({ hook_event_name: 'UserPromptSubmit', prompt: 'my secret words' });
  const dir = join(stateDir, 'dispatch-log');
  const text = readFileSync(join(dir, readdirSync(dir)[0]), 'utf8');
  const line = JSON.parse(text.trim());
  assert.deepEqual(line.hooks.map((h) => h.outcome), ['ok', 'exited with code 3']);
  assert.ok(line.hooks.every((h) => h.ms >= 0) && line.event === 'UserPromptSubmit');
  assert.doesNotMatch(text, /secret/);
});
