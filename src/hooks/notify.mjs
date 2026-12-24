// Codex's `notify` names a program inside the ChatGPT app's folder, whose name holds the app's version, so an app update that
// happens while the app is closed leaves every turn ending in "after_agent hook failed". The entry is moved to the installed version.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { compareVersions } from './stale.mjs';

const PACKAGED = /\\WindowsApps\\([^\\_]+)_([\d.]+)_([^\\]+)\\/;
const PACKAGES = 'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages';

const installedPackages = () => execFileSync('reg.exe', ['query', PACKAGES], { encoding: 'latin1', windowsHide: true }).split(/\r?\n/).map((line) => line.split('\\').pop().trim());

// notify with its program in the installed version of the same package, or null when there is nothing to move.
export function movedNotify(notify, packages, exists = existsSync) {
  const [program, ...rest] = notify ?? [];
  const [, name, version, build] = program?.match(PACKAGED) ?? [];
  if (!name || exists(program)) return null;
  const newest = packages.map((full) => full.match(/^([^_]+)_([\d.]+)_(.+)$/)).filter((m) => m?.[1] === name && m[3] === build)
    .map((m) => m[2]).sort((a, b) => compareVersions(a.split('.').slice(0, 3).join('.'), b.split('.').slice(0, 3).join('.'))).at(-1);
  const moved = newest && program.replace(name + '_' + version + '_', name + '_' + newest + '_');
  return moved && exists(moved) ? [moved, ...rest] : null;
}

export async function repairNotify(codex, { packages = installedPackages, exists = existsSync } = {}) {
  const { config } = await codex.request('config/read', {});
  if (!PACKAGED.test(config.notify?.[0] ?? '') || exists(config.notify[0])) return null;
  const value = movedNotify(config.notify, packages(), exists);
  if (!value) return null;
  await codex.request('config/batchWrite', { edits: [{ keyPath: 'notify', mergeStrategy: 'replace', value }], reloadUserConfig: true });
  return 'notify now runs ' + value[0];
}
