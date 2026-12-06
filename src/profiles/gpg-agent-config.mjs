import { lstatSync } from 'node:fs';
import path from 'node:path';
import { readProfileFiles } from './files.mjs';

export const { repo: gpgConfigRepo, live: gpgConfigLive } = readProfileFiles().gpg.files[0];
export const gpgConfigHomePath = gpgConfigLive.slice('{HOME}/'.length);

// An absent optional file or a not-yet-created target is fine. A link, even in the
// parent directory, would make the one-file exception reach outside its boundary.
export function plainGpgConfigPath(root, rel) {
  const parts = rel.split('/');
  let current = root;
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    let stat;
    try { stat = lstatSync(current); }
    catch (err) { if (err.code === 'ENOENT') return false; throw err; }
    const leaf = i === parts.length - 1;
    if (leaf ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()) {
      throw new Error('GnuPG agent config path is not a plain directory or singly linked file: ' + part);
    }
  }
  return true;
}
