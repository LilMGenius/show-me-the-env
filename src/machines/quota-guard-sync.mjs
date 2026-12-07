import fs from 'node:fs';
import path from 'node:path';
import product from '../../manifest.json' with { type: 'json' };

const bundled = new URL('../../scripts/quota-guard.mjs', import.meta.url);
export const QUOTA_GUARD_MISMATCH = 'quota-guard 판 어긋남';

export function installedQuotaGuard(home) {
  return path.normalize(product.tasks.quotaGuard.runner.replace('{HOME}', () => home));
}

// Refresh an existing installation only; task registration and the next observation belong to the guard.
export function syncQuotaGuard(file) {
  const failed = (detail) => `warning: ${QUOTA_GUARD_MISMATCH}: could not update the installed script (${detail})`;
  try {
    const installed = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!installed) return null;
    if (!installed.isFile()) return failed('not a regular file');
    const contents = fs.readFileSync(bundled);
    if (contents.equals(fs.readFileSync(file))) return null;

    const staging = fs.mkdtempSync(path.join(path.dirname(file), '.quota-guard-'));
    try {
      const next = path.join(staging, path.basename(file));
      fs.writeFileSync(next, contents, { mode: installed.mode & 0o777 });
      fs.renameSync(next, file);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
    return 'quota-guard: updated installed script; the next scheduled reading will use it';
  } catch (error) {
    if (!(error instanceof Error) || typeof error.code !== 'string') throw error;
    return failed(error.code);
  }
}
