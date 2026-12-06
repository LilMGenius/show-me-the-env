import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { whichAll } from '../src/adapters.mjs';
import { fillPass, readFleet } from '../src/machines/queue.mjs';
import { readLoads } from '../src/machines/session.mjs';

const runners = [{ id: 'quiet', host: 'quiet.example' }, { id: 'ready', host: 'ready.example' }];
const load = { running: 0, freeGB: 20, diskFreeGB: 400, names: [], skills: new Set(), ciJobs: 0 };

function queue(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-queue-ssh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (name) => path.join(dir, name);
  const queueFile = at('queue.json');
  const units = (ids) => writeFileSync(queueFile, JSON.stringify({ units: ids.map((id) => ({ id, name: id, base: 'project@main', repository: 'project', prompt: 'prompt.md', model: 'gpt-6.2-sol' })) }));
  units([]);
  for (const folder of ['project/.git', '.agents/skills/modelchk', '.agents/skills/model-ladder/scripts', '.omo', '.opencodex']) mkdirSync(at(folder), { recursive: true });
  writeFileSync(at('prompt.md'), 'Synthetic queued work');
  writeFileSync(at('.agents/skills/modelchk/SKILL.md'), '# Model check\n');
  writeFileSync(at('.agents/skills/model-ladder/scripts/ladder.mjs'), '');
  writeFileSync(at('.omo/omo.jsonc'), JSON.stringify({ '[codex]': { agents: {} } }));
  writeFileSync(at('.opencodex/config.json'), JSON.stringify({ modelDiscovery: { knownModels: { example: { ids: ['gpt-6.2-sol'] } } } }));
  writeFileSync(at('fleet.json'), JSON.stringify({ runners, workspace: dir, runnerRoot: 'C:/test-runner', agentCli: 'agent.exe', routes: { claude: 'http://route.example', gpt: 'http://127.0.0.1:1' } }));
  const fleet = readFleet(at('fleet.json'), { queueFile, home: dir });
  const io = {
    roster: () => ({ names: new Set(), spaces: new Set() }),
    git: async () => 'a'.repeat(40),
    gatherInputs: async () => ({ bytes: 0, skipped: 0, shared: [] }),
    startSession: async () => ({ ok: true }),
    doneSessions: async () => [],
  };
  return { at, fleet, queueFile, units, io };
}

// A native executable on Windows (CreateProcess cannot run a shell script), a PATH script elsewhere.
async function quietSsh(at) {
  const env = { ...process.env, PATH: at(''), SSH_FIXTURE: at('') };
  if (process.platform === 'win32') {
    // Windows environment keys are case-insensitive; don't leave the original Path beside the fixture.
    for (const key of Object.keys(env)) if (key !== 'PATH' && key.toUpperCase() === 'PATH') delete env[key];
    const source = `using System; using System.IO; using System.Threading;
public static class SshFixture { public static void Main() {
  string dir = Environment.GetEnvironmentVariable("SSH_FIXTURE");
  File.WriteAllText(Path.Combine(dir, "ready"), "");
  while (!File.Exists(Path.Combine(dir, "release"))) Thread.Sleep(50);
} }`;
    writeFileSync(at('ssh.cs'), source);
    const q = (file) => "'" + file.replaceAll("'", "''") + "'";
    const pwsh = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const build = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-Command', `Add-Type -Path ${q(at('ssh.cs'))} -OutputAssembly ${q(at('ssh.exe'))} -OutputType ConsoleApplication`], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(build.status, 0, build.stderr || String(build.error));
  } else {
    writeFileSync(at('ssh'), '#!/bin/sh\n: > "$SSH_FIXTURE/ready"\nwhile [ ! -f "$SSH_FIXTURE/release" ]; do /bin/sleep 0.05; done\n', { mode: 0o755 });
  }
  const [ssh] = await whichAll('ssh', { env });
  assert.equal(ssh, at(process.platform === 'win32' ? 'ssh.exe' : 'ssh'));
  return { ssh, env };
}

function beforeAbort(promise, signal, failure) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error(failure));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

test('a pass returns by the SSH deadline even when its runner process never replies', async (t) => {
  const { at, fleet, queueFile, io } = queue(t);
  const tools = await quietSsh(at);
  const onlyQuiet = { ...fleet, runners: runners.slice(0, 1) };
  const watcher = watch(at(''));
  t.after(() => watcher.close());
  const ready = new Promise((resolve) => watcher.on('change', (_, name) => { if (name === 'ready') resolve(); }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pass = fillPass({ fleet: onlyQuiet, queueFile, io: { ...io, readLoads: (f, opts) => readLoads(f, tools, opts) }, shadow: true });
  try {
    await beforeAbort(ready, AbortSignal.timeout(10_000), 'the SSH stub did not start');
    t.mock.timers.tick(45_000);
    const result = await beforeAbort(pass, AbortSignal.timeout(8_000), 'silent SSH still holds the pass at the 45-second deadline');
    assert.equal(result.free.quiet, 0);
  } finally {
    writeFileSync(at('release'), ''); // Also cleanly releases the stub on the old code.
    await pass;
  }
});

test('two consecutive unread passes divert --place until the runner can be probed again', async (t) => {
  const ctx = queue(t);
  let now = Date.parse('2026-01-01T00:00:00Z');
  t.mock.method(Date, 'now', () => now);
  let quietAnswers = false;
  const probes = [];
  const starts = [];
  ctx.fleet.ciSeatCost = 2;
  ctx.io.readLoads = async ({ runners: polled }) => {
    probes.push(polled.map((r) => r.id));
    return Object.fromEntries(polled.map(({ id }) => [id, id === 'quiet' ? (quietAnswers ? load : null) : { ...load, ciJobs: 2 }]));
  };
  ctx.io.startSession = async (_fleet, runner, { cap, model, effort }) => {
    starts.push({ runner: runner.id, cap, model, effort });
    return { ok: true };
  };
  const pass = (options = {}, shadow = false) => fillPass({ ...ctx, options, shadow });
  ctx.units(['first']);
  assert.deepEqual((await pass({ place: 'first=quiet' })).picks, [], 'a single failure does not override --place');
  quietAnswers = true;
  assert.deepEqual((await pass({ place: 'first=quiet' })).picks, [{ id: 'first', runner: 'quiet' }]);
  quietAnswers = false;
  ctx.units(['first', 'second']);
  ctx.io.sessionStatus = async () => 'first | running since 00:00:00';
  assert.deepEqual((await pass({ place: 'second=quiet' })).picks, [], 'success reset the failure streak');
  assert.deepEqual((await pass({ place: 'second=quiet' }, true)).picks, [], 'a shadow read does not count as another watcher pass');
  const failed = await pass({ place: 'second=quiet' });
  assert.deepEqual(failed.picks, [{ id: 'second', runner: 'ready' }]);
  assert.deepEqual(failed.running, ['first'], 'an existing launch is not moved or assumed dead');
  assert.deepEqual(failed.free, { quiet: 0, ready: 1 }, 'CI jobs still reserve seats on the fallback runner');
  assert.deepEqual(starts.at(-1), { runner: 'ready', cap: 2, model: 'gpt-6.2-sol', effort: 'high' });

  ctx.units(['first', 'second', 'third']);
  quietAnswers = true;
  now += 599_999;
  assert.deepEqual((await pass({ place: 'third=quiet' })).picks, [{ id: 'third', runner: 'ready' }]);
  assert.deepEqual(probes.at(-1), ['ready'], 'no probe during the full cooldown');
  ctx.units(['first', 'second', 'third', 'fourth']);
  now += 1;
  assert.deepEqual((await pass({ place: 'fourth=quiet' })).picks, [{ id: 'fourth', runner: 'quiet' }]);
  assert.deepEqual(probes.at(-1), ['quiet', 'ready']);
  quietAnswers = false;
  ctx.units(['first', 'second', 'third', 'fourth', 'fifth']);
  assert.deepEqual((await pass({ place: 'fifth=quiet' })).picks, [], 'first failure after recovery does not reopen the cooldown');
  const downLines = readFileSync(ctx.fleet.log, 'utf8').split(/\r?\n/).filter((line) => line.includes('runner quiet down until '));
  assert.equal(downLines.length, 1);
  assert.match(downLines[0], /2026-01-01T00:10:00\.000Z: .+/);
});
