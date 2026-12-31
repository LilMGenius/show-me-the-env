// A folder of its own for each relay, tunnel or settings file a test starts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const temp = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
