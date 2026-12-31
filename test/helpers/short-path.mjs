// The 8.3 name Windows gives a folder (ADMINI~1 for Administrator), which TEMP holds for some accounts and which names the same folder
// as its long path. null where the volume keeps none.
import { spawnSync } from 'node:child_process';

export function shortPath(dir) {
  if (process.platform !== 'win32') return null;
  const r = spawnSync('cmd.exe', ['/d', '/c', 'for %I in ("' + dir + '") do @echo %~sI'], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true });
  const short = r.stdout.trim();
  return short && short.toLowerCase() !== dir.toLowerCase() ? short : null;
}
