import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function tmp(t, label) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-exec-' + label + '-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
