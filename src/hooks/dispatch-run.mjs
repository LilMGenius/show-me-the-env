// Runs every plugin hook of one Codex event side by side and answers with the one joined result.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { join } from 'node:path';
import { joinAnswers } from './dispatch-join.mjs';
import { directStart } from './dispatch-launch.mjs';
import { writeLog } from './dispatch-log.mjs';
import { planHooks, rootsFor } from './dispatch-plan.mjs';

// What Codex appends to a hook it hands to PowerShell (build_command in codex-rs/hooks/src/engine/command_runner.rs).
const EXIT_TAIL = '\nif ($?) { exit 0 }\nif ($LASTEXITCODE) { exit $LASTEXITCODE }\nexit 1';

const agentFile = (stateDir, id) => join(stateDir, 'agents', id.replace(/[^\w-]/g, '_'));

// Codex leaves agent_id and agent_type out of an MCP hook's arguments, but names the calling thread. A subagent's agent_id is
// its thread id and its session_id its parent's (subagent_hook_context in codex-rs/core/src/hook_runtime.rs), and its type
// comes with its SubagentStart.
function withAgent(input, threadId, stateDir) {
  if (input.hook_event_name === 'SubagentStart' && input.agent_id) {
    mkdirSync(join(stateDir, 'agents'), { recursive: true });
    writeFileSync(agentFile(stateDir, input.agent_id), String(input.agent_type ?? ''));
    return input;
  }
  if (input.agent_id || !threadId || threadId === input.session_id) return input;
  let type = 'default';
  try { type = readFileSync(agentFile(stateDir, threadId), 'utf8') || type; } catch { /* started before agenv answered its hooks */ }
  return { ...input, agent_id: threadId, agent_type: type };
}

function endTree(child) {
  if (process.platform === 'win32') spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
  else child.kill('SIGKILL');
}

// A session waits for its hooks while renders and builds fill the processor, so a hook goes before them. On 2026-12-25 at 100% load a
// hook that needs 0.1 s took 0.09 s this way and 0.15 s without, at the median of 96 runs each. What a hook starts is back at normal.
function goFirst(child) {
  if (process.platform !== 'win32' || !child.pid) return;
  try { setPriority(child.pid, constants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* it has already ended */ }
}

function runHook(hook, { input, env, codexHome, node }) {
  return new Promise((done) => {
    const started = performance.now();
    const start = directStart(hook.command, { root: hook.root, node });
    const [file, args] = start.direct ? [start.file, start.args] : ['pwsh.exe', ['-NoProfile', '-Command', start.line + EXIT_TAIL]];
    const data = hook.root && join(codexHome, 'plugins/data', hook.plugin + '-' + hook.market);
    let stdout = '';
    let stderr = '';
    let timer;
    const finish = (result) => {
      clearTimeout(timer);
      done({ name: hook.name, guard: hook.guard, stdout, stderr, finished: performance.now(), ms: Math.round(performance.now() - started), ...result });
    };
    const child = spawn(file, args, {
      cwd: existsSync(input.cwd ?? '') ? input.cwd : codexHome, windowsHide: true, stdio: 'pipe',
      env: hook.root ? { ...env, PLUGIN_ROOT: hook.root, CLAUDE_PLUGIN_ROOT: hook.root, PLUGIN_DATA: data, CLAUDE_PLUGIN_DATA: data } : env,
    });
    goFirst(child);
    child.stdout.setEncoding('utf8').on('data', (text) => { stdout += text; });
    child.stderr.setEncoding('utf8').on('data', (text) => { stderr += text; });
    child.stdin.on('error', () => { /* a hook may end without reading its input */ });
    child.on('error', (error) => finish({ error: 'could not start: ' + error.message }));
    child.on('close', (code) => finish({ code }));
    timer = setTimeout(() => { finish({ error: 'timed out after ' + hook.timeout + ' s' }); endTree(child); }, hook.timeout * 1000);
    child.stdin.end(JSON.stringify(input));
  });
}

// One line for each plugin whose hooks wait for an approval, once a session: `told` holds the plugins already named.
function waiting(skipped, told) {
  const fresh = [...new Set(skipped.map(({ id }) => id))].filter((id) => !told.has(id));
  for (const id of fresh) told.add(id);
  return fresh.map((id) => id + ': hooks skipped, ' + skipped.find((s) => s.id === id).reason + '. To run them again open /hooks and press t.');
}

// `told` is the session's own; `secondsOf` gives a planned hook's limit.
export async function runEvent({ codexHome, stateDir, bundles, switchedOff, env, input: given, threadId, told, node = process.execPath, secondsOf = (hook) => hook.timeout }) {
  const started = performance.now();
  const input = withAgent(given, threadId, stateDir);
  const event = input.hook_event_name;
  const wanted = { codexHome, event, input, switchedOff };
  const hashes = new Map(await Promise.all(rootsFor(wanted).map(async (root) => [root, await bundles.hash(root)])));
  const checked = performance.now();
  const { run, skipped } = planHooks({ ...wanted, verify: (root) => hashes.get(root) });
  if (!run.length && !skipped.length) return {};
  const results = await Promise.all(run.map((hook) => runHook({ ...hook, timeout: secondsOf(hook) }, { input, env, codexHome, node })));
  const { output, failures } = joinAnswers(event, results);
  const lines = [output.systemMessage, ...waiting(skipped, told)].filter(Boolean);
  if (lines.length) output.systemMessage = lines.join('\n\n');
  const failed = new Map(failures.map((f) => [f.name, f.failure]));
  writeLog(stateDir, {
    event, session: input.session_id, thread: threadId, tool: input.tool_name, ms: Math.round(performance.now() - started), trustMs: Math.round(checked - started),
    hooks: results.map((r) => ({ name: r.name, ms: r.ms, outcome: failed.get(r.name) ?? 'ok' })), skipped: skipped.map((s) => ({ name: s.name, reason: s.reason })),
  });
  return output;
}
