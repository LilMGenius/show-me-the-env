import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sessionScrubProgram } from '../src/machines/session-scrub.mjs';

const guardPath = (home, host) => path.join(home, host, 'skills', 'noise-scrub', 'scripts', 'sessions', 'lib', 'directory-capture.mjs');
const installed = ['.claude', '.agents'].some((host) => existsSync(guardPath(os.homedir(), host)));
const name = 'test-run';
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-scrub-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'sessions', name), work = path.join(dir, 'work'), home = path.join(root, 'home');
  mkdirSync(work, { recursive: true });
  git(work, 'init', '-q');
  git(work, '-c', 'user.name=Test Person', '-c', 'user.email=test@example.com', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'test commit', '--allow-empty');
  const tips = [git(work, 'rev-parse', 'HEAD')];
  const run = (args) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-'], {
    input: sessionScrubProgram({ root, name, tips, home, ...args }),
    encoding: 'utf8', timeout: 20_000,
  }));
  return { root, dir, work, home, run };
}

const put = (file, body) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, body); };

test('runner scrub needs its guard and keeps a changed or live checkout', (t) => {
  const s = fixture(t);
  put(path.join(s.dir, 'VERDICT.md'), 'Verdict: landed\n');
  assert.deepEqual(s.run({ verdictOnly: true }), { verdict: 'Verdict: landed\n' });
  assert.equal(existsSync(s.dir), true, 'reading the runner stamp never removes the folder');
  assert.match(s.run().kept, /capture guard is not installed/);
  put(guardPath(s.home, '.agents'), 'export const directoryCapture = async () => null;\n');
  assert.match(s.run({ tips: ['a'.repeat(40)] }).kept, /head does not match/);
  const pid = path.join(s.dir, 'pid.txt');
  put(pid, String(process.pid));
  assert.match(s.run().kept, /still be live/);
  rmSync(pid);
  const scratch = path.join(s.work, 'not-preserved.txt');
  put(scratch, 'uncommitted work\n');
  assert.match(s.run().kept, /holds local work/);
  assert.equal(existsSync(scratch), true);
});

test('runner scrub stays inside the session, leaving siblings and shared inputs', (t) => {
  const s = fixture(t);
  const shared = path.join(s.root, 'shared'), marker = path.join(shared, 'input.txt');
  const sibling = path.join(s.root, 'sessions', 'test-run-other', 'keep.txt');
  put(marker, 'shared\n');
  put(sibling, 'sibling\n');
  symlinkSync(shared, path.join(s.dir, 'linked-input'), 'junction');
  symlinkSync(shared, path.join(s.root, 'sessions', 'linked-run'), 'junction');
  put(guardPath(s.home, '.claude'), 'export const directoryCapture = async () => null;\n');
  assert.match(s.run({ name: 'linked-run' }).kept, /session path is linked/);
  assert.match(s.run({ name: '../shared' }).kept, /invalid session target/);
  assert.deepEqual(s.run(), { removed: true });
  assert.deepEqual(s.run(), { missing: true });
  assert.equal(existsSync(marker), true);
  assert.equal(existsSync(sibling), true);
});

test('installed noise-scrub keeps an uncollected transcript and allows cleanup after capture', { skip: !installed }, (t) => {
  const s = fixture(t);
  const body = 'Keep this request until a durable prompt snapshot contains it.';
  const transcript = path.join(s.dir, 'out', 'transcript.jsonl');
  put(transcript, JSON.stringify({ type: 'user', timestamp: '2026-01-01T00:00:00Z', message: { content: body } }) + '\n');
  const records = path.join(s.root, 'records');
  const snapshot = '# PROMPT-20260101-0900\n\n```text\n' + body + '\n```\n';
  const madeInSession = path.join(s.dir, 'records');
  put(path.join(madeInSession, 'capture.md'), snapshot);
  const run = (snapshots) => s.run({ home: os.homedir(), capture: { snapshots } });
  assert.match(run([madeInSession]).kept, /uncaptured input/);
  assert.equal(existsSync(transcript), true);
  put(path.join(records, 'capture.md'), snapshot);
  assert.deepEqual(run([records]), { removed: true });
  assert.equal(existsSync(s.dir), false);
});
