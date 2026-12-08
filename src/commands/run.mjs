// agenv run: runs a command at your commit on another machine, in a free lane there, and keeps a receipt. The machine holds no sign-in,
// signing key or token: your commit goes to a bare copy of the repository on it, and the command runs in a checkout of that commit.
// --routes keeps the relays and tunnels that runner sessions reach their model through (routes.mjs). The queue and the sessions it starts belong to machinekit.
import path from 'node:path';
import { RunRefusal } from '../machines/snapshot-commit.mjs';
import { transportFactory } from '../machines/transport.mjs';
import { runOnMachine, showLanes, summaryLine } from '../machines/remote-run.mjs';
import { keepRoutes, routeTools } from '../machines/routes.mjs';
import { readRouteSettings } from '../machines/route-settings.mjs';
import { acquire } from '../locks.mjs';
import { installStepsOf, UsageError } from './context.mjs';

const USAGE = 'usage: agenv run --host <ssh host | local> --runner-root <folder on that machine> [--lanes <n>] [--install "<command>"]... [--no-install] [--commit <sha>] [--holder <name>] [--timeout <minutes>] [--wait <minutes>] [--receipt <file>] <worktree> -- <command and arguments>\n       agenv run --show --host <ssh host | local> --runner-root <folder> [--lanes <n>]';
const FLEET_USAGE = 'usage: agenv run --routes [--fleet <file>]';

function positive(label, value, fallback) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!(n > 0)) throw new UsageError(label + ' takes a number above 0, got ' + value);
  return n;
}

// The queue, the sessions it starts and the quota guard run from the machinekit skill now; one line says so.
export const MOVED_TO_MACHINEKIT = 'agenv run no longer runs the queue or its sessions: use the machinekit skill (node scripts/queue/run.mjs --queue <file> [--watch], --session, --sessions, --fetch); agenv run --routes stays here.';

export async function queueMoved() { throw new UsageError(MOVED_TO_MACHINEKIT); }

export async function runCommand(values, m) {
  if (values.routes) return routesCommand(values, m);
  if (values.queue || values.session || values.sessions || values.fetch) throw new UsageError(MOVED_TO_MACHINEKIT);
  const [worktree, ...command] = m.args ?? [];
  const host = values.host;
  const root = values['runner-root'];
  if (!host || !root) throw new UsageError('agenv run needs --host (an ssh host name, or local for a folder on this machine) and --runner-root (the folder on that machine that holds its copies and lanes).\n' + USAGE);
  const lanes = positive('--lanes', values.lanes, 1);
  if (!Number.isInteger(lanes)) throw new UsageError('--lanes takes a whole number, got ' + values.lanes);
  const lines = [];
  const onLine = (text) => (m.live && !values.json ? m.live(text) : lines.push(text.replace(/\n$/, '')));
  let reach;
  try { reach = await transportFactory({ host, root, env: m.env }); } catch (e) { throw new UsageError(e.message); }
  const { transportFor } = reach;
  if (values.show) {
    const shown = await showLanes({ transportFor, root: reach.root, lanes, onLine });
    return { status: shown.exit === 0 ? 'satisfied' : 'failed', exitCode: shown.exit, lines };
  }
  if (!worktree || !command.length) throw new UsageError('agenv run needs a worktree and, after --, the command to run there.\n' + USAGE);
  const install = installStepsOf(values);
  try {
    const done = await runOnMachine({
      worktree: path.resolve(worktree), commit: values.commit, holder: values.holder, command, install, transportFor,
      root: reach.root, lanes,
      timeoutMinutes: positive('--timeout', values.timeout, undefined), waitMinutes: positive('--wait', values.wait, undefined),
      systemTemp: Boolean(values['system-temp']), env: m.env, receiptFile: values.receipt?.[0], receiptsDir: path.join(m.stateRoot, 'receipts'), onLine,
    });
    onLine(summaryLine(done) + '\n');
    return { status: done.exit === 0 ? 'satisfied' : 'failed', exitCode: done.exit, receipt: done.receiptFile, lines };
  } catch (e) {
    if (!(e instanceof RunRefusal)) throw e;
    return { status: 'failed', exitCode: e.exitCode, error: e.message, lines: [...lines, 'agenv run: ' + e.message] };
  }
}

// The fleet settings live in the person's own file: --fleet, else fleet.json under agenv's state folder on this machine.
const fleetFileOf = (values, m) => path.resolve(values.fleet ?? path.join(m.stateRoot, 'fleet.json'));
function fleetOf(values, m) {
  try { return readRouteSettings(fleetFileOf(values, m), { home: m.home }); } catch (e) { throw new UsageError(e.message + '\n' + FLEET_USAGE); }
}

// The routes keeper runs once per settings file on a machine: a copy started while another holds the lock (a logon task beside a hand-started one, a second task run)
// exits before it touches a port, a tunnel or the state, with EXIT_HELD, so a task's failure
// restart tries again each minute and takes over once the other copy ends. The lock is
// proper-lockfile's (src/locks.mjs), refreshed while its holder lives and stale 10 s after it dies.
export const EXIT_HELD = 75;
async function once(m, key) {
  try { return await acquire([key], { lockRoot: path.join(m.stateRoot, 'locks'), retries: 0 }); }
  catch (e) { if (e.code === 'ELOCKED') return null; throw e; }
}
const held = (what, file) => ({ status: 'conflict', exitCode: EXIT_HELD, lines: ['agenv run ' + what + ': another copy already runs for ' + file + '; this one exits and changes nothing'] });

// --routes runs until stopped, like --watch: the relays answer and the tunnels are kept up while it runs.
async function routesCommand(values, m) {
  const fleet = fleetOf(values, m);
  if (!fleet.relays.length && !fleet.tunnels.length) throw new UsageError('The fleet settings name no relays and no tunnels for --routes to keep.\n' + FLEET_USAGE);
  const release = await once(m, 'run --routes ' + fleetFileOf(values, m).toLowerCase());
  if (!release) return held('--routes', fleetFileOf(values, m));
  const lines = [];
  const onLine = (line) => (m.live && !values.json ? m.live(line + '\n') : lines.push(line));
  try { await keepRoutes({ fleet, tools: await routeTools(m.env), env: m.env, signal: m.signal, onLine }); }
  catch (e) { return { status: 'failed', exitCode: 1, error: e.message, lines: [...lines, 'agenv run --routes: ' + e.message] }; }
  finally { await release(); }
  return { status: 'cancelled', exitCode: 130, lines };
}
