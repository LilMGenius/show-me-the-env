// Codex's `notify` and the desktop app's node_repl server name programs inside the app's folder, whose name holds the app's version,
// so an app update that happens while the app is closed leaves every turn ending in "after_agent hook failed" and node_repl failing
// to start. Each such path is moved to the installed version.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { compareVersions } from './versions.mjs';

const PACKAGED = /\\WindowsApps\\([^\\_]+)_([\d.]+)_([^\\]+)\\/;
const PACKAGES = 'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages';

const installedPackages = () => execFileSync('reg.exe', ['query', PACKAGES], { encoding: 'latin1', windowsHide: true }).split(/\r?\n/).map((line) => line.split('\\').pop().trim());

// A path inside a package folder moved to the installed version of the same package, or null when there is nothing to move.
export function movedPath(file, packages, exists = existsSync) {
  const [, name, version, build] = file?.match?.(PACKAGED) ?? [];
  if (!name || exists(file)) return null;
  const newest = packages.map((full) => full.match(/^([^_]+)_([\d.]+)_(.+)$/)).filter((m) => m?.[1] === name && m[3] === build)
    .map((m) => m[2]).sort((a, b) => compareVersions(a.split('.').slice(0, 3).join('.'), b.split('.').slice(0, 3).join('.'))).at(-1);
  const moved = newest && file.replace(name + '_' + version + '_', name + '_' + newest + '_');
  return moved && exists(moved) ? moved : null;
}

export function movedNotify(notify, packages, exists = existsSync) {
  const [program, ...rest] = notify ?? [];
  const moved = movedPath(program, packages, exists);
  return moved ? [moved, ...rest] : null;
}

export async function repairAppPaths(codex, { packages = installedPackages, exists = existsSync } = {}) {
  const { config } = await codex.request('config/read', {});
  const repl = config.mcp_servers?.node_repl ?? {};
  let list;
  const installed = () => (list ??= packages());
  const stale = (value) => String(value).split(';').some((part) => PACKAGED.test(part) && !exists(part));
  const move = (value) => {
    if (typeof value !== 'string' || !stale(value)) return null;
    const moved = value.split(';').map((part) => movedPath(part, installed(), exists) ?? part).join(';');
    return moved === value ? null : moved;
  };
  const edits = [];
  if (stale(config.notify?.[0] ?? '')) {
    const value = movedNotify(config.notify, installed(), exists);
    if (value) edits.push({ keyPath: 'notify', mergeStrategy: 'replace', value });
  }
  for (const [keyPath, current] of [['mcp_servers.node_repl.command', repl.command],
    ...Object.entries(repl.env ?? {}).map(([key, value]) => ['mcp_servers.node_repl.env.' + key, value])]) {
    const value = move(current);
    if (value) edits.push({ keyPath, mergeStrategy: 'replace', value });
  }
  if (!edits.length) return null;
  await codex.request('config/batchWrite', { edits, reloadUserConfig: true });
  return 'moved ' + edits.map((edit) => edit.keyPath).join(', ') + ' to the installed app';
}
