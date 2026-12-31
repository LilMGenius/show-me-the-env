// Repositories with ignored files, and a profile to keep them in.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { whichAll } from '../../src/adapters.mjs';
import { run } from '../../src/runtime.mjs';
import { machine } from '../../src/commands/context.mjs';
import { ignoredCommand } from '../../src/commands/ignored.mjs';

// agenv ignored copies the ignored files a person chose by class (ledgers, .omo and .re0 work, evidence, notes) into their private
// profile and back.
// Every repository, file and value here is invented; the "network" is the absence of any: the module imports none.
export const [GIT] = await whichAll('git');

export const git = async (cwd, ...args) => assert.equal((await run({ executable: GIT, args, cwd, timeoutMs: 60_000 })).exit, 0, args.join(' '));

export function put(base, rel, text) {
  const file = path.join(base, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

export async function world(t) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'agenv-ignored-test-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const root = path.join(base, 'work');
  const alpha = path.join(root, 'alpha');
  mkdirSync(alpha, { recursive: true });
  await git(alpha, 'init', '--quiet');
  put(alpha, '.gitignore', 'TODO*.md\nevidence/\nnotes/\nnode_modules/\ndist/\n.env\n');
  put(alpha, 'README.md', 'tracked\n');
  put(alpha, 'package.json', '{}\n');
  put(alpha, 'TODO.mine.md', 'ledger one\n');
  put(alpha, 'evidence/run1/log.txt', 'evidence one\n');
  put(alpha, 'notes/ideas.md', 'note one\n');
  put(alpha, 'notes/token.pem', 'x\n');
  put(alpha, 'notes/leaky.md', 'AKIA' + 'ABCDEFGHIJKLMNOP' + '\n');
  put(alpha, 'notes/blob.bin', 'a\0b');
  put(alpha, 'notes/huge.md', 'x'.repeat(2 * 1024 * 1024 + 1));
  put(alpha, 'node_modules/pkg/NOTES.md', 'dependency\n');
  put(alpha, 'dist/NOTES.md', 'build output\n');
  put(alpha, '.env', 'A=1\n');
  await git(alpha, 'add', '.gitignore', 'README.md');
  const beta = path.join(root, 'group', 'beta');
  mkdirSync(beta, { recursive: true });
  await git(beta, 'init', '--quiet');
  put(beta, '.gitignore', 'TODO*.md\n');
  put(beta, 'TODO.b.md', 'ledger two\n');
  const profile = path.join(base, 'profile');
  mkdirSync(profile);
  put(profile, 'manifest.json', '{}\n');
  const env = { ...process.env, AGENV_STATE_ROOT: path.join(base, 'state') };
  const m = { ...machine({ 'state-root': path.join(base, 'state') }, env), remoteOf: async () => ({ repository: 'example/profile', visibility: 'private' }) };
  const go = (values, over = {}) => ignoredCommand({ root: [root], 'data-root': profile, ...values }, { ...m, ...over });
  return { base, root, alpha, beta, profile, go, m };
}
