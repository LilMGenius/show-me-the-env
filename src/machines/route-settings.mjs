// The part of the fleet settings file that agenv run --routes reads: the runners' ssh hosts, the placeholder token, the relays on this
// machine and the tunnels to the runners. The queue and the sessions that use the rest of the file belong to machinekit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function readRouteSettings(file, { home = os.homedir() } = {}) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error('The fleet settings ' + file + ' could not be read (' + (e.code ?? e.message) + '). Its shape is in docs/MACHINES.md.'); }
  const need = (ok, what) => { if (!ok) throw new Error('The fleet settings ' + file + ' need ' + what + '. Its shape is in docs/MACHINES.md.'); };
  need(Array.isArray(raw.runners) && raw.runners.length && raw.runners.every((r) => /^[\w.-]+$/.test(r?.id ?? '') && /^[\w][\w@.-]*$/.test(r?.host ?? '')), 'runners, each with an id and an ssh host');
  const isPort = (p) => Number.isInteger(p) && p > 0 && p < 65536;
  // A relay puts a key in, so its proxy is on this machine and the key never crosses a network.
  need(raw.relays === undefined || (Array.isArray(raw.relays) && raw.relays.every((r) => isPort(r?.port) && /^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(r.upstream ?? '') && (r.key === undefined || r.key === 'cli-proxy-api'))), 'relays, each with a port, an upstream http address on this machine and, if set, the key cli-proxy-api');
  need(raw.tunnels === undefined || (Array.isArray(raw.tunnels) && raw.tunnels.every((t) => raw.runners.some((r) => r.id === t?.runner) && isPort(t.remote) && isPort(t.local))), 'tunnels, each naming a runner of the list, its port there (remote) and the relay port here (local)');
  const here = path.dirname(path.resolve(file));
  const homed = (p) => p.replace(/^~(?=[\\/]|$)/, home);
  return {
    token: raw.routeToken ?? 'relay',
    relays: (raw.relays ?? []).map((r) => ({ port: r.port, upstream: r.upstream, key: r.key ?? null, logDir: r.logDir ? homed(r.logDir) : path.join(here, 'relay-logs', String(r.port)) })),
    tunnels: (raw.tunnels ?? []).map((t) => ({ runner: t.runner, host: raw.runners.find((r) => r.id === t.runner).host, remote: t.remote, local: t.local })),
    routesLog: raw.routesLog ? homed(raw.routesLog) : path.join(here, 'routes.log'),
  };
}
