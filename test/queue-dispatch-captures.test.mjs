import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runPreflight } from '../src/machines/queue.mjs';

const CAPTURE = 'PROMPT-20010101-123456';
const QUOTE = 'A synthetic dispatch requirement.';
const CAPTURE_PATH = 'docs/notes/snapshots/messages.md';
const CAPTURE_TEXT = '## ' + CAPTURE + '\n\n```\n' + QUOTE + '\n```\n';
const commit = (repo) => git(repo, '-c', 'user.name=Example', '-c', 'user.email=test@example.invalid', 'commit', '--quiet', '--no-gpg-sign', '-m', 'Update fixture');

function git(repo, ...args) {
  return execFileSync('git', ['-c', 'core.autocrlf=false', '-C', repo, ...args], { encoding: 'utf8', windowsHide: true }).trim();
}

function write(repo, file, text) {
  const dest = path.join(repo, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, text);
}

function cloneFixture(base, name) {
  const origin = path.join(base, 'origin-' + name);
  fs.mkdirSync(origin);
  git(origin, 'init', '--quiet', '-b', 'main');
  write(origin, CAPTURE_PATH, '# Captures\n');
  git(origin, 'add', '.');
  commit(origin);
  const leader = path.join(base, 'workspace with spaces', name);
  git(base, 'clone', '--quiet', origin, leader);
  return { origin, leader };
}

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agenv-dispatch-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const project = cloneFixture(base, 'project');
  const records = cloneFixture(base, 'records');
  const workspace = path.dirname(project.leader);
  write(project.leader, 'TODO.local.md', '# Project\n\n**[P1-01] Update example**: **진행**(등록 2001-01-01, 기한 2001-01-02, ' + CAPTURE + ', 기기 러너 아무나). 바꾸는 곳: src/example.mjs. 재개 조건: 변경이 검사를 통과한다.\n');
  write(records.leader, 'TODO.local.md', '# Records\n');
  const brief = process.env.AGENV_TEST_DISPATCH_BRIEF ?? path.join(base, 'brief.mjs');
  if (!process.env.AGENV_TEST_DISPATCH_BRIEF) {
    // Stand-in for the separately installed brief CLI. Read the docs the child actually sees;
    // the same fixture can be run against the real consumer as an integration check.
    write(base, 'brief.mjs', `
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
const { positionals: [, repo], values } = parseArgs({ allowPositionals: true, options: {
  scan: { type: 'string' }, snapshots: { type: 'string', multiple: true }, json: { type: 'boolean' },
} });
const dirs = values.snapshots ?? [repo, ...fs.readdirSync(values.scan).map(name => path.join(values.scan, name))].map(dir => path.join(dir, 'docs'));
const stamp = fs.readFileSync(path.join(repo, 'TODO.local.md'), 'utf8').match(/PROMPT-\\d{8}-\\d{6}/)[0];
for (const dir of dirs) {
  const capture = path.join(dir, 'notes/snapshots/messages.md');
  if (!fs.existsSync(capture)) continue;
  const text = fs.readFileSync(capture, 'utf8');
  if (!text.includes('## ' + stamp)) continue;
  console.log(JSON.stringify({ block: text, faults: [] }));
  process.exit(0);
}
console.log(JSON.stringify({ faults: ['캡처 없는 대표님 글: ' + stamp] }));
process.exitCode = 1;
`);
  }
  const fleet = { workspace, preflight: { command: ['node', brief, '{ledgerEntry}', '{workspace}/{repository}', '--scan', '{workspace}', '--json'] } };
  const check = () => runPreflight(fleet, { repository: 'project', ledgerEntry: 'project TODO.local.md P1-01' });
  return { project, records, check };
}

test('dispatch includes a capture on origin/main of a scanned ledger repo even when its leader checkout is behind', async (t) => {
  const { records, check } = fixture(t);
  const leaderHead = git(records.leader, 'rev-parse', 'HEAD');
  const leaderStatus = git(records.leader, 'status', '--porcelain');
  assert.equal(git(records.leader, 'rev-parse', 'refs/remotes/origin/main'), leaderHead);
  write(records.origin, CAPTURE_PATH, CAPTURE_TEXT);
  git(records.origin, 'add', '.');
  commit(records.origin);

  const result = await check();

  assert.equal(result.ok, true, result.why);
  assert.ok(result.block.includes(QUOTE), 'the brief carried the original capture');
  assert.equal(git(records.leader, 'rev-parse', 'HEAD'), leaderHead);
  assert.equal(git(records.leader, 'status', '--porcelain'), leaderStatus);
  assert.equal(fs.readFileSync(path.join(records.leader, CAPTURE_PATH), 'utf8').trim(), '# Captures');
});

test('dispatch holds when origin/main removed a capture that still exists in the leader checkout', async (t) => {
  const { project, check } = fixture(t);
  write(project.origin, CAPTURE_PATH, CAPTURE_TEXT);
  git(project.origin, 'add', '.');
  commit(project.origin);
  git(project.leader, 'fetch', '--quiet', 'origin');
  const oldMain = git(project.leader, 'rev-parse', 'refs/remotes/origin/main');
  write(project.leader, CAPTURE_PATH, CAPTURE_TEXT);
  git(project.origin, 'rm', '--quiet', '-r', 'docs');
  commit(project.origin);

  const result = await check();

  assert.equal(result.exit, 1);
  assert.ok(result.why.includes(CAPTURE), result.why);
  assert.notEqual(git(project.leader, 'rev-parse', 'refs/remotes/origin/main'), oldMain);
  assert.equal(fs.readFileSync(path.join(project.leader, CAPTURE_PATH), 'utf8'), CAPTURE_TEXT);
});

test('dispatch holds when origin/main cannot be refreshed, even if the local ref has the capture', async (t) => {
  const { project, check } = fixture(t);
  write(project.origin, CAPTURE_PATH, CAPTURE_TEXT);
  git(project.origin, 'add', '.');
  commit(project.origin);
  git(project.leader, 'fetch', '--quiet', 'origin');
  git(project.leader, 'remote', 'set-url', 'origin', path.join(project.origin, 'missing.git'));

  const result = await check();

  assert.deepEqual(result, { ok: false, exit: 1, why: 'captures for project: could not fetch origin/main' });
});
