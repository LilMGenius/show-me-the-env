import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { doneScript, FETCH_MS, fetchSession, gatherInputs, launchFile, leaderCheck, loadScript, lowerScript, outStageScript, parseDone, parseLoad, publicRemote, secretFiles, startScript, startSession, statusScript } from '../src/machines/session.mjs';
import { findGit, gitIn } from '../src/git.mjs';
import { run } from '../src/runtime.mjs';
import { spawnSync } from 'node:child_process';

// The runner side of the queue as seen from this machine: the parts decided by their inputs. Every value is invented.
test('load: a runner reports sessions, free memory and disk, boot time, skills and known or unknown CI job counts', () => {
  assert.deepEqual(parseLoad('3 41.49999904632568359375 alpha,beta\r\nBOOT 2026-12-07T15:10:29.1234567Z\r\nSKILLS one,two\r\nDISK 41875931136\r\nCI 2\r\n'), { running: 3, freeGB: 41.5 - 2 ** -20, diskFreeGB: 39, names: ['alpha', 'beta'], skills: new Set(['one', 'two']), lowered: 0, ciJobs: 2, bootAt: Date.parse('2026-12-07T15:10:29.123Z') });
  assert.deepEqual(parseLoad('0 12 \r\nSKILLS \r\nDISK 0\r\nCI 0\r\nLOWERED 4\r\n'), { running: 0, freeGB: 12, diskFreeGB: 0, names: [], skills: new Set(), lowered: 4, ciJobs: 0, bootAt: null });
  for (const unknown of ['', 'CI ?\nDISK ?\nBOOT ?\n', 'CI 3broken\nDISK 3broken\nBOOT 2026\n']) {
    const load = parseLoad('1 12 alpha\n' + unknown);
    assert.deepEqual([load.ciJobs, load.diskFreeGB, load.bootAt], [null, null, null]);
  }
  assert.equal(parseLoad(''), null, 'an unreachable runner reads as unread');
  const script = loadScript('D:/runner', 'agent.exe');
  assert.match(script, /FreePhysicalMemory[^;]+InvariantCulture/, 'the admission probe sends an unrounded GiB reading with a decimal point');
  assert.match(script, /LastBootUpTime\.ToUniversalTime\(\)\.ToString\('o'\)/);
  assert.match(script, /Name='agent\.exe'/);
  assert.match(script, /-like 'D:\\runner\\agents\\\*'/);
  assert.match(script, /'\*session-run\.mjs\*'/, 'both the earlier and the current wrapper name a live session');
  assert.doesNotMatch(script, /LOWERED/);
  assert.doesNotMatch(loadScript('D:/runner', 'agent.exe', 'Normal'), /LOWERED/, 'Normal lowers nothing');
  const lowering = loadScript('D:/runner', 'agent.exe', 'BelowNormal');
  assert.match(lowering, /-like 'D:\\runner\\\*'/);
  assert.match(lowering, /if \(\$g\.PriorityClass -eq 'Normal'\) \{ \$g\.PriorityClass = 'BelowNormal'/);
  assert.match(lowering, /'LOWERED ' \+ \$low$/);
});

// After a reboot a session's process can take the id of a long-gone parent of system processes (36RR72E 2026-12-08: node.exe
// got pid 1552, the dead parent of csrss and wininit), and a walk by ParentProcessId alone then lowered services.exe, the WSL VM
// and sshd below Normal. A child counts only when it was created after the process it names as its parent.
const pwshPath = ['C:/Program Files/PowerShell/7/pwsh.exe', '/usr/bin/pwsh', '/usr/local/bin/pwsh'].find((p) => existsSync(p));
test('load: lowering a runner session tree skips processes whose parent id was reused after they started', { skip: !pwshPath && 'pwsh is not installed' }, (t) => {
  const fake = [
    "$t0 = [datetime]'2026-12-08T00:57:00'; $t1 = [datetime]'2026-12-08T01:14:00'",
    '$script:rows = @(',
    "  [pscustomobject]@{ ProcessId = 1552; ParentProcessId = 900; Name = 'node.exe'; ExecutablePath = 'C:\\runner\\agents\\node.exe'; CommandLine = 'node session-run.mjs'; CreationDate = $t1 },",
    "  [pscustomobject]@{ ProcessId = 1600; ParentProcessId = 1552; Name = 'claude.exe'; ExecutablePath = 'C:\\tools\\claude.exe'; CommandLine = 'claude'; CreationDate = $t1.AddSeconds(5) },",
    "  [pscustomobject]@{ ProcessId = 2104; ParentProcessId = 1552; Name = 'wininit.exe'; ExecutablePath = 'C:\\Windows\\System32\\wininit.exe'; CommandLine = 'wininit.exe'; CreationDate = $t0 },",
    "  [pscustomobject]@{ ProcessId = 2180; ParentProcessId = 2104; Name = 'services.exe'; ExecutablePath = 'C:\\Windows\\System32\\services.exe'; CommandLine = 'services.exe'; CreationDate = $t0.AddSeconds(1) }",
    ')',
    '$script:classes = @{}; foreach ($r in $script:rows) { $script:classes[[int]$r.ProcessId] = \'Normal\' }',
    'function Get-CimInstance { $script:rows }',
    'function Get-Process { param([int]$Id) $o = [pscustomobject]@{ Id = $Id }; $o | Add-Member -MemberType ScriptProperty -Name PriorityClass -Value { $script:classes[[int]$this.Id] } -SecondValue { param($v) $script:classes[[int]$this.Id] = [string]$v }; $o }',
  ].join('\n');
  const show = "; 'CLASSES ' + (($script:classes.GetEnumerator() | Sort-Object Name | ForEach-Object { '' + $_.Name + '=' + $_.Value }) -join ' ')";
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-lower-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'lower.ps1');
  writeFileSync(file, fake + '\n' + lowerScript('C:/runner', 'BelowNormal').replace(/^; /, '') + show + '\n');
  const r = spawnSync(pwshPath, ['-NoProfile', '-NonInteractive', '-File', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /LOWERED 2/);
  assert.match(r.stdout, /CLASSES 1552=BelowNormal 1600=BelowNormal 2104=Normal 2180=Normal/);
});

// The queue, agenv run --session --runner <id> and --runner auto all start through startSession, so it refuses the leader itself: a runner
// the settings mark as the leader before anything is sent, and a runner whose ssh answers from a machine the register names as the leader.
test('leader: a session never starts on the leader, by its runner entry or by the machine its ssh reaches', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-session-leader-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const promptFile = path.join(dir, 'prompt.txt');
  writeFileSync(promptFile, 'Do it.\n');
  const fleet = { root: 'C:/runner', agentCli: 'C:/runner/agents/cli/agent.exe', routes: { claude: 'http://127.0.0.1:9' }, token: 'relay', sessionEnv: {}, sessionPath: [], sessionPrompts: {}, cap: 6, leaders: ['MACHINE-L'] };
  const calls = [];
  const io = (answer) => ({ ps: async (tools, host, script) => { calls.push(script); return { ok: true, out: answer + '\r\n', err: '' }; }, scp: async (tools, args) => { calls.push(args); return { ok: true, err: '' }; } });
  const opts = { name: 'unit-one', promptFile, model: 'opus', minutes: 30 };
  const marked = await startSession(fleet, {}, { id: 'RUNNER-L', host: 'runner-l.example', leader: 'its register row lead has role "leader"' }, opts, io('relay 200'));
  assert.deepEqual([marked, calls], [{ ok: false, message: 'RUNNER-L is the leader (its register row lead has role "leader"); no session starts there' }, []]);
  const alias = await startSession(fleet, {}, { id: 'RUNNER-A', host: 'alias.example' }, opts, io('leader MACHINE-L'));
  assert.deepEqual(alias, { ok: false, message: 'RUNNER-A (alias.example) answers as MACHINE-L, the leader in the register; no session starts there' });
  assert.equal(calls.length, 1, 'only the start check ran');
  assert.match(calls[0], /^if \(@\('MACHINE-L'\) -contains \$env:COMPUTERNAME\) \{ 'leader ' \+ \$env:COMPUTERNAME \} elseif \(Test-Path 'C:\/runner\/sessions\/unit-one'\)/);
  assert.equal(leaderCheck([]), '', 'with no leader known the start check is as before');
  assert.equal(leaderCheck(["it's; bad", 'OK-1']), "if (@('OK-1') -contains $env:COMPUTERNAME) { 'leader ' + $env:COMPUTERNAME } else");
});

// 2026-12-05: Grok answers through the same opencodex route as GPT, so a grok session's start check asks that route, not Claude's.
test('route: a gpt or grok session is checked against the opencodex route, any other against the Claude route', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-session-route-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const promptFile = path.join(dir, 'prompt.txt');
  writeFileSync(promptFile, 'Do it.\n');
  const fleet = { root: 'C:/runner', agentCli: 'C:/runner/agents/cli/agent.exe', routes: { claude: 'http://127.0.0.1:9001', gpt: 'http://127.0.0.1:9002' }, token: 'relay', sessionEnv: {}, sessionPath: [], sessionPrompts: {}, cap: 6, leaders: [] };
  const checked = async (model) => {
    const calls = [];
    const io = { ps: async (tools, host, script) => { calls.push(script); return { ok: true, out: 'no cli\r\n', err: '' }; }, scp: async () => ({ ok: true, err: '' }) };
    await startSession(fleet, {}, { id: 'RUNNER-A', host: 'a.example' }, { name: 'unit-one', promptFile, model, minutes: 30 }, io);
    return calls[0];
  };
  assert.match(await checked('xai/grok-4.7'), /127\.0\.0\.1:9002\/v1\/models/);
  assert.match(await checked('grok-4.7'), /127\.0\.0\.1:9002\/v1\/models/);
  assert.match(await checked('gpt-6.2-astra'), /127\.0\.0\.1:9002\/v1\/models/);
  assert.match(await checked('opus'), /127\.0\.0\.1:9001\/v1\/models/);
});

test('leader: the start check\'s leader step is PowerShell that names this machine when it is a leader and passes on otherwise', { skip: process.platform !== 'win32' && 'PowerShell is a Windows program here' }, async () => {
  const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const said = async (script) => (await run({ executable: powershell, args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], timeoutMs: 60_000 })).stdout.text.trim();
  const here = process.env.COMPUTERNAME ?? os.hostname();
  assert.equal(await said(leaderCheck(['NOT-THIS-ONE', here.toLowerCase()]) + "if ($false) { 'no' } else { 'next check' }"), 'leader ' + here);
  assert.equal(await said(leaderCheck(['NOT-THIS-ONE']) + "if ($true) { 'next check' }"), 'next check');
});

test('priority: a session starts at its runner\'s priority class, and at the default without one', () => {
  assert.match(startScript('node run.mjs', 'D:\\s', 'BelowNormal'), /PriorityClass = \[uint32\]16384 \}; .*ProcessStartupInformation = \[ciminstance\]\$si/);
  assert.match(startScript('node run.mjs', 'D:\\s', 'Idle'), /PriorityClass = \[uint32\]64 /);
  const plain = startScript('node run.mjs', "D:\\it's", null);
  assert.doesNotMatch(plain, /ProcessStartupInformation/);
  assert.match(plain, /CurrentDirectory = 'D:\\it''s'/);
});

test('status: the session list reads the runner\'s sessions folder, or one session by name', () => {
  assert.match(statusScript('D:/runner'), /^Get-ChildItem 'D:\/runner\/sessions' -Directory  -ErrorAction/);
  assert.match(statusScript('D:/runner', "it's"), /-Filter 'it''s'/);
});

test('finished sessions: each session folder with out/DONE and when DONE was written', () => {
  assert.match(doneScript('D:/runner'), /^Get-ChildItem 'D:\/runner\/sessions' -Directory .*'out\/DONE'.*LastWriteTimeUtc\.ToString\('o'\)/);
  assert.deepEqual(parseDone('alpha 2026-01-02T03:04:05.0000000Z\r\nnot a line\r\nbeta 2026-01-02T03:05:00Z\r\n'), [{ name: 'alpha', doneAt: Date.parse('2026-01-02T03:04:05Z') }, { name: 'beta', doneAt: Date.parse('2026-01-02T03:05:00Z') }]);
});

test('origin: a session clone names the public repository, with any user or token in the remote left out', () => {
  assert.equal(publicRemote('https://user:token@git.example.com/team/project.git'), 'https://git.example.com/team/project.git');
  assert.equal(publicRemote('git@git.example.com:team/project.git\n'), 'https://git.example.com/team/project.git');
  assert.equal(publicRemote('ssh://git@git.example.com/team/project'), 'https://git.example.com/team/project.git');
  assert.equal(publicRemote('C:/repos/project'), null);
});

test('inputs: a folder holding a credential, by name or by text, never leaves this machine', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-session-inputs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'sub'));
  mkdirSync(path.join(dir, 'node_modules'));
  writeFileSync(path.join(dir, 'notes.md'), 'plain notes\n');
  writeFileSync(path.join(dir, 'sub', '.env'), 'X=1\n');
  writeFileSync(path.join(dir, 'sub', 'log.txt'), 'token ghp_' + 'a'.repeat(36) + '\n');
  writeFileSync(path.join(dir, 'node_modules', 'id_rsa'), 'not read\n');
  assert.deepEqual(secretFiles(dir).sort(), ['sub/.env', 'sub/log.txt']);
});

test('launch settings: the wrapper on the runner gets the CLI, the routes, the session environment and the person\'s own prompts', () => {
  const fleet = { agentCli: 'D:/runner/agents/cli/agent.exe', cliVersion: '9.9.9', routes: { claude: 'http://127.0.0.1:9001', gpt: 'http://127.0.0.1:9002' }, token: 'placeholder', sessionEnv: { TOOL_HOME: 'D:\\runner\\tool' }, sessionPath: ['D:\\runner\\bin'], sessionPrompts: { continuePrompt: 'Go on.' } };
  assert.deepEqual(launchFile(fleet, { mode: 'write', model: 'opus', minutes: 60, effort: 'high' }), { mode: 'write', model: 'opus', minutes: 60, effort: 'high', cli: 'D:\\runner\\agents\\cli\\agent.exe', cliVersion: '9.9.9', routes: fleet.routes, token: 'placeholder', env: { TOOL_HOME: 'D:\\runner\\tool' }, pathPrefix: ['D:\\runner\\bin'], continuePrompt: 'Go on.' });
  // With the runner root known, every non-interactive bash of the session sources the guard; a setting the person names still wins.
  assert.deepEqual(launchFile({ ...fleet, root: 'D:/runner' }, { mode: 'write', model: 'opus', minutes: 60 }).env, { BASH_ENV: 'D:/runner/bin/runner-guard.sh', TOOL_HOME: 'D:\\runner\\tool' });
  assert.equal(launchFile({ ...fleet, root: 'D:/runner', sessionEnv: { BASH_ENV: 'D:/own.sh' } }, { mode: 'write', model: 'opus', minutes: 60 }).env.BASH_ENV, 'D:/own.sh');
});

const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash';
const bashMissing = !existsSync(bash) && 'bash is not installed at ' + bash;
const guard = fileURLToPath(new URL('../src/machines/runner-guard.sh', import.meta.url)).replaceAll('\\', '/');
const bashSays = (script, env) => run({ executable: bash, args: ['-c', script], env: { ...process.env, ...env }, timeoutMs: 30_000 });

test('bash guard: killall is refused even without a system killall on PATH', { skip: bashMissing }, async () => {
  const r = await bashSays('killall agenv-guard-test-no-such-image', { PATH: '', BASH_ENV: guard });
  assert.equal(r.exit, 1, r.stderr.text);
  assert.match(r.stderr.text, /refused on this shared runner/);
});

// The taskkill guard is for the Windows shared runners' Git Bash. Put only an inert taskkill on
// PATH so even a regression in the guard cannot stop a process on the test machine.
test('bash guard: taskkill by image name or filter is refused in Git Bash and in a child bash', { skip: process.platform !== 'win32' ? 'taskkill is a Windows command; this guard uses Git Bash on Windows runners' : bashMissing }, async (t) => {
  const bin = mkdtempSync(path.join(os.tmpdir(), 'agenv-guard-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(path.join(bin, 'taskkill'), '#!/bin/bash\nexit 42\n', { mode: 0o755 });
  const env = { PATH: bin, BASH_ENV: guard };
  const image = 'agenv-guard-test-no-such-image.exe';
  for (const command of ['taskkill //F //IM ' + image, 'taskkill /f /im ' + image, 'taskkill.exe //FI "IMAGENAME eq ' + image + '"']) {
    const r = await bashSays(command + '; echo rc=$?', env);
    assert.match(r.stdout.text, /\brc=1\b/, command + ': ' + r.stderr.text);
    assert.match(r.stderr.text, /refused on this shared runner/, command);
  }
  const child = `"$BASH" -c 'taskkill //F //IM ${image}; echo child-rc=$?'`;
  assert.match((await bashSays(child, env)).stdout.text, /child-rc=1\b/, 'a child bash inherits BASH_ENV');
  const sourced = await bashSays('source ' + JSON.stringify(guard) + '; ' + child, { ...env, BASH_ENV: '' });
  assert.match(sourced.stdout.text, /child-rc=1\b/, 'a child of a shell that sourced the guard inherits its functions');
  const byPid = await bashSays('taskkill //PID 42 //F', env);
  assert.equal(byPid.exit, 42, byPid.stderr.text);
});

test('inputs: inputs/<file> comes from the unit\'s repository, an untracked path is copied, a tracked one is left to the checkout only in its own repository, and media and scratch stay here', async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'agenv-session-gather-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const git = await findGit();
  const workspace = path.join(base, 'work'), root = path.join(workspace, 'notes'), repo = path.join(workspace, 'project');
  for (const d of [path.join(root, 'records', 'run', 'cache.local'), path.join(root, 'records', 'run', 'frames'), path.join(root, 'docs'), path.join(repo, '.git')]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(repo, 'TODO.local.md'), 'ledger\n');
  writeFileSync(path.join(root, 'docs', 'tracked.md'), 'tracked\n');
  writeFileSync(path.join(root, 'records', 'run', 'result.json'), '{}\n');
  writeFileSync(path.join(root, 'records', 'run', 'clip.mp4'), 'video\n');
  writeFileSync(path.join(root, 'records', 'run', 'cache.local', 'key.txt'), 'scratch\n');
  writeFileSync(path.join(root, 'records', 'run', 'frames', 'f1.png'), 'frame\n');
  for (const args of [['init', '--quiet'], ['add', 'docs/tracked.md']]) assert.ok((await gitIn(git, root, args)).ok);
  const fleet = { inputsDir: path.join(base, 'staged'), inputsRoot: root, workspace, skipFolders: ['frames'] };
  const u = { name: 'unit-one', repository: 'project', inputs: ['inputs/TODO.local.md (copy of the ledger)', 'docs/tracked.md', 'records/run/', 'records/missing.json'] };
  const got = await gatherInputs(fleet, { git, env: process.env }, u);
  const dir = path.join(base, 'staged', 'unit-one');
  assert.equal(readFileSync(path.join(dir, 'TODO.local.md'), 'utf8'), 'ledger\n');
  // The unit works in project, whose checkout holds no notes file, so a file notes tracks is copied (sfxgen and coggs units lost
  // RENAME-CONTRACTS.md, IP-SCOPE.md and PRICING.md this way on 2026-12-02 and 12-03).
  assert.equal(readFileSync(path.join(dir, 'docs', 'tracked.md'), 'utf8'), 'tracked\n');
  assert.equal(readFileSync(path.join(dir, 'records', 'run', 'result.json'), 'utf8'), '{}\n');
  for (const left of ['clip.mp4', 'cache.local', 'frames']) assert.equal(existsSync(path.join(dir, 'records', 'run', left)), false, left);
  assert.deepEqual([got.shared, got.skipped], [[], 4]);
  assert.match(readFileSync(path.join(dir, 'SKIPPED.txt'), 'utf8'), /records\/missing\.json \(not found\)/);
  // A unit of the inputs root's own repository already has the tracked file in its checkout.
  await gatherInputs(fleet, { git, env: process.env }, { name: 'unit-two', repository: 'notes', inputs: ['docs/tracked.md', 'records/run/'] });
  const own = path.join(base, 'staged', 'unit-two');
  assert.equal(existsSync(path.join(own, 'docs', 'tracked.md')), false);
  assert.equal(readFileSync(path.join(own, 'records', 'run', 'result.json'), 'utf8'), '{}\n');
});

// A session's work/out can hold a git work tree, node_modules or a link the session made; copied file by file they once held a pass
// nine minutes (20,800 files). The runner stages the rest and the pass copies that once.
test('results: a nested work tree, node_modules and links in work/out stay on the runner, and the rest is staged for one copy', { skip: process.platform !== 'win32' && 'PowerShell and robocopy are Windows programs' }, async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'agenv-stage-test-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const out = path.join(base, 'work', 'out');
  const put = (rel, text = rel) => { mkdirSync(path.dirname(path.join(out, rel)), { recursive: true }); writeFileSync(path.join(out, rel), text); };
  put('result.md'); put('run/log.txt'); put('tool/check.mjs');
  put('wt/.git', 'gitdir: elsewhere'); put('wt/src/big.js');
  put('tool/node_modules/pkg/index.js');
  mkdirSync(path.join(out, 'deep', 'clone', '.git'), { recursive: true }); put('deep/clone/readme.md');
  symlinkSync(base, path.join(out, 'link'), 'junction');
  const stage = path.join(base, 'stage');
  // Windows PowerShell, the shell a runner answers ssh with.
  const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const said = async (dir) => (await run({ executable: powershell, args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(outStageScript(dir, stage), 'utf16le').toString('base64')], timeoutMs: 60_000 })).stdout.text.split(/\r?\n/).filter(Boolean);
  const lines = await said(out);
  assert.deepEqual(lines.filter((l) => l.startsWith('SKIP ')).sort(), ['SKIP deep/clone', 'SKIP link', 'SKIP tool/node_modules', 'SKIP wt']);
  assert.equal(lines.at(-1), 'STAGED');
  const staged = readdirSync(path.join(stage, 'out'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(path.join(stage, 'out'), path.join(e.parentPath ?? e.path, e.name)).replaceAll('\\', '/')).sort();
  assert.deepEqual(staged, ['result.md', 'run/log.txt', 'tool/check.mjs']);
  assert.deepEqual(await said(path.join(out, 'run')), ['CLEAN']);
  assert.deepEqual(await said(path.join(base, 'missing')), ['NONE']);
});

test('results: every copy of a fetch shares one time box, and a work/out copy that runs out of it is left on the runner with its command', async (t) => {
  const dest = mkdtempSync(path.join(os.tmpdir(), 'agenv-fetch-test-'));
  t.after(() => rmSync(dest, { recursive: true, force: true }));
  const copies = [];
  const io = {
    ps: async (tools, host, script) => ({ ok: true, err: '', out: script.includes('robocopy') ? 'SKIP wt\r\nSTAGED\r\n' : script.includes("'STATUS.md','out'") ? 'out\r\n' : script.includes('rev-parse') ? 'e'.repeat(40) + '\r\n' : '' }),
    scp: async (tools, args, timeoutMs) => { copies.push({ from: args[0], timeoutMs }); return args[0].includes('/fetch-stage/') ? { ok: false, timedOut: true, err: '' } : { ok: true, err: '' }; },
  };
  const r = await fetchSession({ root: 'C:/runner' }, {}, { id: 'RUNNER-A', host: 'runner-a.example' }, 'unit-1', dest, [], io);
  assert.ok(copies.length >= 2 && copies.every((c) => c.timeoutMs > 0 && c.timeoutMs <= FETCH_MS), JSON.stringify(copies));
  assert.ok(copies.some((c) => c.from === 'runner-a.example:C:/runner/fetch-stage/unit-1/out'), 'the staged copy is what comes home');
  assert.ok(r.lines.includes('work/out left on the runner: wt (a nested work tree, node_modules or a link)'), r.lines.join('\n'));
  assert.ok(r.lines.some((l) => l.startsWith('work/out not copied within ' + FETCH_MS / 60000 + ' min; copy it by hand: scp -r runner-a.example:C:/runner/sessions/unit-1/work/out ')), r.lines.join('\n'));
  assert.equal(r.tip, 'e'.repeat(40));
});
