import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFleet } from '../../src/machines/queue.mjs';
import { parseTable, pass } from '../../scripts/quota-guard.mjs';

// Opt out of idle CI reservations so the base cap controls non-CI scenarios.
export const RUNNERS = [{ id: 'RUNNER-A', host: 'runner-a.example', machine: 'MACHINE-A', gpu: true, ciReserve: 0 }, { id: 'RUNNER-B', host: 'runner-b.example', machine: 'MACHINE-B', gpu: false, ciReserve: 0 }];
export const unit = (id, more = {}) => ({ id, name: id.toLowerCase(), repository: 'project', base: 'project@origin/main', machineClass: 'any runner', startNow: 'queued', files: ['src/' + id + '.mjs'], prompt: 'prompts/' + id + '.md', minutes: 30, ...more });
export const load = (running, more = {}) => ({ running, freeGB: 64, diskFreeGB: 1000, names: [], skills: new Set(['known-skill']), ...more });

export function world(t) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'agenv-queue-test-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, 'home');
  const skills = path.join(home, '.agents', 'skills');
  mkdirSync(path.join(skills, 'model-ladder', 'scripts'), { recursive: true });
  mkdirSync(path.join(skills, 'modelchk'), { recursive: true });
  mkdirSync(path.join(home, '.omo'), { recursive: true });
  mkdirSync(path.join(home, '.opencodex'), { recursive: true });
  writeFileSync(path.join(skills, 'model-ladder', 'scripts', 'ladder.mjs'), 'process.exit(0);\n');
  writeFileSync(path.join(skills, 'modelchk', 'SKILL.md'), '# modelchk\n');
  writeFileSync(path.join(home, '.omo', 'omo.jsonc'), '// invented\n' + JSON.stringify({ '[codex]': { agents: { 'lazycodex-worker-low': { model: 'claude-sonnet-9-9', reasoning: 'low' }, 'lazycodex-worker-medium': { model: 'claude-opus-9-9', reasoning: 'medium' }, 'lazycodex-worker-high': { model: 'claude-opus-9-9', reasoning: 'high' } } } }));
  writeFileSync(path.join(home, '.opencodex', 'config.json'), JSON.stringify({ modelDiscovery: { knownModels: { route: { ids: ['claude-fable-9-1', 'claude-fable-9-2', 'gpt-6.2-sol', 'gpt-6.2-astra', 'xai/grok-4.7'] } } } }));
  const workspace = path.join(base, 'work');
  mkdirSync(path.join(workspace, 'project', '.git'), { recursive: true });
  mkdirSync(path.join(workspace, 'prompts'), { recursive: true });
  const queueDir = path.join(base, 'queue');
  mkdirSync(queueDir);
  const queueFile = path.join(queueDir, 'QUEUE.json');
  const fleetFile = path.join(base, 'fleet.json');
  const shareFile = path.join(base, 'shares.json'), now = new Date(), reset = new Date(+now + 3_600_000).toISOString();
  const { state } = pass({ rows: parseTable(`seat@example.com on 20% Fable 20% ${reset}`), now, servesFable: () => true });
  writeFileSync(shareFile, JSON.stringify(state));
  writeFileSync(fleetFile, JSON.stringify({ runners: RUNNERS, runnerRoot: 'C:/runner', workspace, agentCli: 'agents/cli/agent.exe', routes: { claude: 'http://127.0.0.1:9', gpt: 'http://127.0.0.1:8' }, models: { claudeLaunchPoints: 20, shareFile }, promptNotes: ['Launcher note.'] }));
  const units = (list) => { for (const u of list) writeFileSync(path.join(workspace, u.prompt), 'Do ' + u.id + '.\n'); writeFileSync(queueFile, JSON.stringify({ units: list })); };
  const calls = { started: [], fetched: [] };
  const io = (more = {}) => ({
    readLoads: async () => ({ 'RUNNER-A': load(5), 'RUNNER-B': load(6) }),
    roster: () => ({ names: new Set(), spaces: new Set() }),
    sessionStatus: async (fleet, runner, name) => name + ' | done exit 0, 3 turns, 9 s',
    doneSessions: async () => [],
    fetchEnded: async (fleet, runner, name) => { calls.fetched.push(name); return { fetch: 'git fetch x refs/heads/fleet/' + name, tip: 'c'.repeat(40), last: 'DONE ' + name }; },
    gatherInputs: async (fleet, u) => ({ dir: path.join(base, 'inputs', u.name), bytes: 0, skipped: 0, shared: [] }),
    ensureShared: async () => { throw new Error('no shared input expected'); },
    startSession: async (fleet, runner, opts) => { calls.started.push({ runner: runner.id, ...opts }); return { ok: true, message: 'started' }; },
    git: async () => 'd'.repeat(40) + '\n',
    ...more,
  });
  return { base, home, workspace, queueFile, fleetFile, units, io, calls, fleet: () => readFleet(fleetFile, { queueFile, home }) };
}
