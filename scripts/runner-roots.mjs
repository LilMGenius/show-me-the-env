const HOST = '{HOST}';

// Both fan-out commands validate every destination before touching a runner. Only an SSH alias can supply
// the directory name; local has no remote alias, so local runs continue to supply an explicit path.
export function runnerRoots(hosts, template, { allowTilde = false } = {}) {
  const raw = String(template ?? '').replaceAll('\\', '/').replace(/\/$/, '');
  const allowed = allowTilde ? /^[A-Za-z]:\/[\w./ ~-]+$/ : /^[A-Za-z]:\/[\w./ -]+$/;
  return new Map(hosts.map((host) => {
    if (!/^\w[\w@.-]*$/.test(host)) throw new Error('invalid runner host: ' + host);
    const alias = host.split('@').at(-1);
    if (raw.includes(HOST) && (host === 'local' || !/^\w(?:[\w.-]*[\w-])?$/.test(alias))) {
      throw new Error('runner root {HOST} needs an SSH alias: ' + host);
    }
    const root = raw.replaceAll(HOST, alias);
    if (!allowed.test(root)) throw new Error('invalid Windows runner root for ' + host + ': ' + root);
    return [host, root];
  }));
}
