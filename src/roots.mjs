// Where agenv reads from. Two roots are kept apart: the application root holds what the package ships,
// the data root holds one person's profile. Both are explicit absolute paths; nothing is guessed from
// the working directory or the home directory, so where a command runs never changes what it reads.
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RuntimeError } from './runtime.mjs';

export const APPLICATION_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function absoluteDirectory(label, value) {
  if (typeof value !== 'string' || !value) throw new RuntimeError('root-missing', label + ' is required');
  if (!path.isAbsolute(value)) throw new RuntimeError('root-relative', label + ' must be an absolute path: ' + value);
  if (!existsSync(value) || !statSync(value).isDirectory()) throw new RuntimeError('root-absent', label + ' is not a directory: ' + value);
  return realpathSync(value);
}

// The data root comes from the caller's flag, else the variable the product manifest names;
// a run with neither stops, so a scheduler's bare environment fails loudly instead of reading
// whatever home directory it was given.
export function selectDataRoot({ flag, env = process.env, variable = 'AGENV_DATA_ROOT' } = {}) {
  const chosen = flag ?? env[variable];
  if (!chosen) throw new RuntimeError('root-missing', 'no profile data root: pass --data-root or set ' + variable);
  const root = absoluteDirectory('data root', chosen);
  if (!existsSync(path.join(root, 'manifest.json'))) throw new RuntimeError('root-not-profile', 'no profile manifest.json in data root: ' + root);
  return root;
}

// Several configured roots can name one directory through different spellings or links; each
// real directory is kept once, in the order first given (arcadia thingsflow#4, PR#8).
export function uniqueRoots(roots) {
  const seen = new Set();
  const out = [];
  for (const r of roots) {
    const real = absoluteDirectory('root', r);
    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(real);
  }
  return out;
}

export function createRuntime({ applicationRoot, dataRoot } = {}) {
  const app = absoluteDirectory('application root', applicationRoot);
  const data = dataRoot === undefined ? null : absoluteDirectory('data root', dataRoot);
  const within = (root, label, relative) => {
    if (!root) throw new RuntimeError('root-missing', label + ' is not set');
    if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || /^[A-Za-z]:/.test(relative)) throw new RuntimeError('path-escape', label + ' path must be relative: ' + relative);
    const full = path.resolve(root, relative);
    const rel = path.relative(root, full);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw new RuntimeError('path-escape', label + ' path leaves its root: ' + relative);
    return full;
  };
  return Object.freeze({
    applicationRoot: app,
    dataRoot: data,
    resource: (relative) => within(app, 'application', relative),
    profilePath: (relative) => within(data, 'profile', relative),
  });
}
