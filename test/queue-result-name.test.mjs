import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fillPass, readFleet } from '../src/machines/queue.mjs';
import { startSession } from '../src/machines/session.mjs';
import { run } from '../src/runtime.mjs';

const runner = { id: 'RUNNER-A', host: 'runner-a.example', machine: 'MACHINE-A', cap: 1 };
const temp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenv-result-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

for (const [label, name, last, wrong, statusFileLine, queueName = 'unit-one'] of [
  ['foreign DONE', 'unit-one', 'DONE unit-other', true],
  ['foreign STATUS despite a matching wrapper line', 'unit-one', 'DONE unit-one', true, 'DONE unit-other'],
  ['retry run name', 'unit-one-r1', 'DONE unit-one-r1', false],
  ['retry prompt’s unit name', 'unit-one-r1', 'DONE unit-one complete', false],
  ['original name in a nested retry STATUS', 'unit-one-r4-r1', 'DONE unit-one-r4-r1', false, 'DONE unit-one 123456789', 'unit-one-r4'],
  ['different retry name', 'unit-one-r1', 'DONE unit-one-r2', true],
]) {
  test(`watcher: ${label} ${wrong ? 'is cut and not published' : 'is accepted'}`, async (t) => {
    const dir = temp(t);
    const workspace = path.join(dir, 'workspace');
    fs.mkdirSync(path.join(workspace, 'project', '.git'), { recursive: true });
    const queueFile = path.join(dir, 'QUEUE.json'), fleetFile = path.join(dir, 'fleet.json');
    const ledgerEntry = 'project TODO.local.md the first unit';
    fs.writeFileSync(queueFile, JSON.stringify({ units: [{ id: 'U1', name: queueName, base: 'project@origin/main', ledgerEntry }] }));
    fs.writeFileSync(fleetFile, JSON.stringify({ runners: [runner], runnerRoot: 'C:/runner', workspace, agentCli: 'agents/cli/agent.exe', routes: { claude: 'http://127.0.0.1:9' } }));
    const fleet = readFleet(fleetFile, { queueFile, home: dir });
    fs.writeFileSync(fleet.state, JSON.stringify({ launched: { U1: { name, host: runner.id } } }));
    const io = {
      readLoads: async () => ({ [runner.id]: { running: 1, freeGB: 20, names: [] } }),
      roster: () => ({ names: new Set(), spaces: new Set() }),
      sessionStatus: async () => name + ' | done exit 0, 1 turns, 2 s',
      doneSessions: async () => [],
      fetchEnded: async (settings) => {
        const dest = path.join(settings.resultsDir, name);
        fs.mkdirSync(path.join(dest, 'work', 'out'), { recursive: true });
        fs.writeFileSync(path.join(dest, 'work', 'out', 'REPORT.md'), 'result payload\n');
        fs.writeFileSync(path.join(dest, 'STATUS.md'), 'In progress\r\n' + (statusFileLine ?? last) + '\r\n');
        return { last, tip: 'c'.repeat(40), fetch: 'fetch fixture branch' };
      },
      carry: async () => ({ ok: true, sha: 'c'.repeat(40), to: 'refs/rescue/' + name }),
    };

    await fillPass({ fleet, queueFile, io });

    const state = JSON.parse(fs.readFileSync(fleet.state, 'utf8'));
    const entry = JSON.parse(fs.readFileSync(queueFile, 'utf8')).units[0].ledgerEntry;
    const report = path.join(fleet.resultsDir, name, 'work', 'out', 'REPORT.md');
    if (wrong) {
      assert.match(state.cut?.U1?.[0]?.why ?? '(not cut)', /^result names another unit\b/);
      assert.equal(state.launched.U1, undefined);
      assert.equal(state.carried?.[name], undefined);
      assert.equal(fs.existsSync(report), false);
      assert.match(entry, /not carried: result names another unit/);
      assert.doesNotMatch(fs.readFileSync(fleet.log, 'utf8'), /: DONE |fetch fixture branch/);
    } else {
      assert.equal(state.cut?.U1, undefined, state.cut?.U1?.[0]?.why);
      assert.equal(state.launched.U1.last, last);
      assert.equal(state.carried[name].to, 'refs/rescue/' + name);
      assert.equal(fs.readFileSync(report, 'utf8'), 'result payload\n');
      assert.equal(entry, ledgerEntry);
    }
  });
}

for (const artifact of ['STATUS.md', 'out/REPORT.md', null]) {
  test(`launcher: ${artifact ? `a checkout with ${artifact} is refused` : 'a clean checkout starts'}`, { skip: process.platform !== 'win32' }, async (t) => {
    const dir = temp(t), root = dir.replaceAll('\\', '/');
    const promptFile = path.join(dir, 'prompt.txt'), work = path.join(dir, 'sessions', 'unit-one', 'work');
    const seed = path.join(dir, 'seed');
    fs.mkdirSync(seed);
    const git = (...args) => execFileSync('git', ['-c', 'user.name=Test Person', '-c', 'user.email=person@example.com', '-c', 'commit.gpgSign=false', ...args], { cwd: seed, stdio: 'pipe' });
    git('init', '-q');
    if (artifact) {
      const file = path.join(seed, artifact);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'DONE unit-other\n');
      git('add', artifact);
    }
    git('commit', '-q', '--allow-empty', '-m', 'fixture base');
    fs.writeFileSync(promptFile, 'Do unit-one.\n');
    const fleet = { root, agentCli: root + '/agent.exe', runnerNode: process.execPath, routes: { claude: 'http://127.0.0.1:9' } };
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const io = {
      ps: async (tools, host, script) => {
        if (script.includes('Invoke-WebRequest')) return { ok: true, out: 'relay 200', err: '' };
        if (script.includes('WriteAllText')) return { ok: true, out: 'ok', err: '' };
        // Run the actual start script, standing in for WMI process creation.
        if (!script.includes('Invoke-CimMethod')) return { ok: true, out: 'moved', err: '' };
        const stub = 'function Invoke-CimMethod { $null = New-Item -ItemType File "' + root + '/started"; @{ ReturnValue = 0; ProcessId = 123 } }; ';
        const r = await run({ executable: powershell, args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(stub + script, 'utf16le').toString('base64')], timeoutMs: 30_000 });
        return { ok: r.exit === 0, out: r.stdout.text, err: r.stderr.text };
      },
      scp: async (tools, [from]) => {
        // Materialize the checkout on the runner without any SSH or push.
        if (from === promptFile) git('clone', '-q', seed, work);
        return { ok: true };
      },
    };

    const result = await startSession(fleet, {}, runner, { name: 'unit-one', model: 'opus', promptFile }, io);

    assert.equal(result.ok, !artifact, result.message);
    assert.equal(fs.existsSync(path.join(dir, 'started')), !artifact);
    if (artifact) {
      assert.match(result.message, /already contains/);
      assert.equal(fs.readFileSync(path.join(work, artifact), 'utf8').trimEnd(), 'DONE unit-other');
    }
  });
}
