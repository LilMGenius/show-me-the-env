// Where agenv reads from. Two roots are kept apart: the application root holds what the package ships,
// the data root holds one person's profile. Both are explicit absolute paths; nothing is guessed from
// the working directory or the home directory, so where a command runs never changes what it reads.
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RuntimeError } from './runtime.mjs';

export const APPLICATION_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// The data root comes from the caller's flag, else the variable the product manifest names;
// a run with neither stops, so a scheduler's bare environment fails loudly instead of reading
// whatever home directory it was given.
export function selectDataRoot({ flag, env = process.env, variable = 'AGENV_DATA_ROOT' } = {}) {
  const chosen = flag ?? env[variable];
  if (!chosen) throw new RuntimeError('root-missing', 'no profile data root: pass --data-root or set ' + variable);
  if (!path.isAbsolute(chosen)) throw new RuntimeError('root-relative', 'data root must be an absolute path: ' + chosen);
  if (!existsSync(chosen) || !statSync(chosen).isDirectory()) throw new RuntimeError('root-absent', 'data root is not a directory: ' + chosen);
  const root = realpathSync(chosen);
  if (!existsSync(path.join(root, 'manifest.json'))) throw new RuntimeError('root-not-profile', 'no profile manifest.json in data root: ' + root);
  return root;
}
