const HOST = '{HOST}';

// A shared profile may name several remote roots. Only Windows can probe those drive paths locally.
export function localRunnerRoots({ hosts = [], root, localRoot } = {}) {
  if (localRoot != null || !root || (typeof root === 'string' && !root.includes(HOST))) return [localRoot ?? root].filter(Boolean);
  return process.platform === 'win32' ? [...runnerRoots(hosts, root).values()] : [];
}

// Why a machine did not answer an ssh call, or null when ssh reached it. A machine that is off, being reinstalled or off the network
// is away, which is nobody's fault to repair here; one that answers and refuses the key or shows another host key is there, and is a
// fault. ssh exits 255 for both, so only its own words tell them apart.
export function awayReason({ status, stderr }) {
  if (status !== 255) return null;
  const line = String(stderr ?? '').split(/\r?\n/).find((l) => /timed out|connection refused|no route to host|host is (down|unreachable)|network is unreachable|could not resolve hostname|connection (reset|closed)/i.test(l));
  return line?.trim() ?? null;
}

// Both fan-out commands validate every destination before touching a runner. Only an SSH alias can supply
// the directory name; local has no remote alias, so local runs continue to supply an explicit path.
export function runnerRoots(hosts, configured, { allowTilde = false, expand = (value) => value } = {}) {
  const byAlias = configured !== null && typeof configured === 'object' && !Array.isArray(configured);
  const allowed = allowTilde ? /^[A-Za-z]:\/[\w./ ~-]+$/ : /^[A-Za-z]:\/[\w./ -]+$/;
  return new Map(hosts.map((host) => {
    if (!/^\w[\w@.-]*$/.test(host)) throw new Error('invalid runner host: ' + host);
    const alias = host.split('@').at(-1);
    if (byAlias && !Object.hasOwn(configured, alias)) throw new Error('missing Windows runner root for ' + host);
    const value = byAlias ? configured[alias] : configured;
    if (value != null && typeof value !== 'string') throw new Error('invalid Windows runner root for ' + host + ': expected a path');
    const raw = expand(value ?? '').replaceAll('\\', '/').replace(/\/$/, '');
    if (raw.includes(HOST) && (host === 'local' || !/^\w(?:[\w.-]*[\w-])?$/.test(alias))) {
      throw new Error('runner root {HOST} needs an SSH alias: ' + host);
    }
    const root = raw.replaceAll(HOST, alias);
    if (!allowed.test(root)) throw new Error('invalid Windows runner root for ' + host + ': ' + root);
    return [host, root];
  }));
}
