// A machine to restore onto, one per call, with every program and profile it knows in its own folder.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function machine(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agenv-migration-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, USERPROFILE: home, LOCALAPPDATA: home, PATH: '', CODEX_HOME: path.join(home, '.codex') };
  return { home, env, platform: process.platform, arch: process.arch };
}

export function put(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}
