// What agenv ignored collects into a profile and puts back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { run } from '../src/runtime.mjs';
import { GIT, git, put, world } from './helpers/ignored.mjs';

const sha = (text) => createHash('sha256').update(text).digest('hex');

test('a file changed after --settled-before waits for a later run and keeps its copy, so a preview and its approval agree while files are written', async (t) => {
  const w = await world(t);
  const cutoff = Date.now() - 60_000;
  const before = new Date(cutoff - 60_000);
  for (const file of [path.join(w.alpha, 'TODO.mine.md'), path.join(w.beta, 'TODO.b.md')]) utimesSync(file, before, before);
  put(w.alpha, 'TODO.fresh.md', 'still being written\n');
  const first = await w.go({ class: 'ledger', 'settled-before': String(cutoff) });
  assert.deepEqual(first.preview.actions.map((a) => a.path).sort(), ['alpha/TODO.mine.md', 'group/beta/TODO.b.md']);
  assert.equal(first.preview.left.unsettled, 1);
  assert.match(first.next, /--settled-before \d+ /);
  put(w.alpha, 'TODO.newer.md', 'written between the preview and its approval\n');
  const done = await w.go({ class: 'ledger', 'settled-before': String(cutoff), approve: first.preview.digest });
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.equal(existsSync(path.join(w.profile, 'ignored', 'alpha', 'TODO.fresh.md')), false);
  put(w.alpha, 'TODO.mine.md', 'ledger one, being edited\n');
  const editing = await w.go({ class: 'ledger', 'settled-before': String(cutoff) });
  assert.deepEqual(editing.preview.actions, [], 'a copied ledger still being edited is neither updated nor dropped');
  assert.equal(editing.preview.left.unsettled, 3);
  assert.equal(readFileSync(path.join(w.profile, 'ignored', 'alpha', 'TODO.mine.md'), 'utf8'), 'ledger one\n');
  await assert.rejects(w.go({ class: 'ledger', 'settled-before': 'soon' }), /--settled-before takes a time/);
});

test('a preview changes nothing, the digest copies exactly that, and a second run has nothing to do', async (t) => {
  const w = await world(t);
  const first = await w.go({});
  assert.equal(first.exitCode, 3);
  assert.equal(existsSync(path.join(w.profile, 'ignored')), false, 'a preview writes nothing');
  assert.match(first.lines.join('\n'), /add alpha\/TODO\.mine\.md \(ledger\)/);
  const wrong = await w.go({ approve: 'not-the-digest' });
  assert.equal(wrong.exitCode, 3);
  assert.equal(existsSync(path.join(w.profile, 'ignored')), false);
  const done = await w.go({ approve: first.preview.digest });
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.equal(readFileSync(path.join(w.profile, 'ignored', 'alpha', 'TODO.mine.md'), 'utf8'), 'ledger one\n');
  assert.equal(readFileSync(path.join(w.profile, 'ignored', 'group', 'beta', 'TODO.b.md'), 'utf8'), 'ledger two\n');
  const manifest = JSON.parse(readFileSync(path.join(w.profile, 'ignored', 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.files.find((f) => f.path === 'alpha/TODO.mine.md'), { path: 'alpha/TODO.mine.md', class: 'ledger', bytes: 11, sha256: sha('ledger one\n') });
  assert.ok(!JSON.stringify(manifest).includes(w.base.replaceAll('\\', '\\\\')), 'no absolute path of this machine is recorded');
  assert.equal(existsSync(path.join(w.profile, 'ignored', 'alpha', 'node_modules')), false);
  assert.equal(existsSync(path.join(w.profile, 'ignored', 'alpha', 'notes', 'leaky.md')), false);
  const again = await w.go({});
  assert.equal(again.exitCode, 0);
  assert.match(again.lines.join('\n'), /nothing to copy/);
  put(w.alpha, 'TODO.mine.md', 'ledger one, edited\n');
  const changed = await w.go({});
  assert.match(changed.lines.join('\n'), /update alpha\/TODO\.mine\.md/);
  assert.equal(changed.exitCode, 3);
});

test('a profile whose remote is not private, or has none, receives nothing', async (t) => {
  const w = await world(t);
  const preview = await w.go({});
  for (const remote of [{ repository: 'example/profile', visibility: 'public' }, { repository: null, visibility: null }]) {
    const refused = await w.go({ approve: preview.preview.digest }, { remoteOf: async () => remote });
    assert.equal(refused.exitCode, 5);
    assert.match(refused.lines.join('\n'), /private/);
    assert.equal(existsSync(path.join(w.profile, 'ignored')), false);
  }
});

test('the store lets a copy named like scratch into a profile that ignores such names, and keeps its bytes', async (t) => {
  const w = await world(t);
  put(w.alpha, 'TODO.mine.local.md', 'a ledger\r\nwith CRLF line ends\r\n');
  await git(w.profile, 'init', '--quiet');
  put(w.profile, '.gitignore', '*.local*\n');
  const first = await w.go({ class: 'ledger' });
  assert.match(first.lines.join('\n'), /store rule \.gitignore/);
  const done = await w.go({ class: 'ledger', approve: first.preview.digest });
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  const ask = (...args) => run({ executable: GIT, args, cwd: w.profile, timeoutMs: 60_000 });
  assert.equal((await ask('check-ignore', '-q', 'ignored/alpha/TODO.mine.local.md')).exit, 1, 'the profile repository does not ignore the copy');
  assert.match((await ask('check-attr', 'text', '--', 'ignored/alpha/TODO.mine.local.md')).stdout.text, /text: unset/);
  assert.equal(readFileSync(path.join(w.profile, 'ignored', 'alpha', 'TODO.mine.local.md'), 'utf8'), 'a ledger\r\nwith CRLF line ends\r\n');
  const again = await w.go({ class: 'ledger' });
  assert.equal(again.exitCode, 0, 'the rules are written once');
});

test('restore puts back what is missing, leaves a differing file alone and reports it', async (t) => {
  const w = await world(t);
  const first = await w.go({});
  await w.go({ approve: first.preview.digest });
  rmSync(w.alpha, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  mkdirSync(w.alpha, { recursive: true });
  await git(w.alpha, 'init', '--quiet');
  put(w.beta, 'TODO.b.md', 'a newer ledger two\n');
  const plan = await w.go({ restore: true });
  assert.equal(plan.exitCode, 3);
  assert.match(plan.lines.join('\n'), /restore alpha\/TODO\.mine\.md/);
  assert.match(plan.lines.join('\n'), /keep group\/beta\/TODO\.b\.md: this machine has a different file/);
  const done = await w.go({ restore: true, approve: plan.preview.digest });
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.equal(readFileSync(path.join(w.alpha, 'TODO.mine.md'), 'utf8'), 'ledger one\n');
  assert.equal(readFileSync(path.join(w.alpha, 'evidence', 'run1', 'log.txt'), 'utf8'), 'evidence one\n');
  assert.equal(readFileSync(path.join(w.beta, 'TODO.b.md'), 'utf8'), 'a newer ledger two\n');
});

test('restore leaves out a copy an earlier version kept of what can be had again', async (t) => {
  const w = await world(t);
  const first = await w.go({});
  await w.go({ approve: first.preview.digest });
  const file = path.join(w.profile, 'ignored', 'manifest.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  const text = 'cache readme\n';
  put(path.join(w.profile, 'ignored'), 'alpha/evidence/.pytest_cache/README.md', text);
  manifest.files.push({ path: 'alpha/evidence/.pytest_cache/README.md', class: 'evidence', bytes: text.length, sha256: sha(text) });
  writeFileSync(file, JSON.stringify(manifest));
  const plan = await w.go({ restore: true });
  assert.deepEqual(plan.preview.actions, []);
  assert.match(plan.lines.join('\n'), /keep alpha\/evidence\/\.pytest_cache\/README\.md: left out, caches/);
});

test('--class narrows the classes, and a long plan shows its first lines and a count per class while the digest covers all of it', async (t) => {
  const w = await world(t);
  const only = await w.go({ class: 'ledger' });
  assert.deepEqual(only.preview.actions.map((a) => a.class), ['ledger', 'ledger']);
  await assert.rejects(w.go({ class: 'memos' }), /No class named memos/);
  for (let i = 0; i < 45; i++) put(w.alpha, 'TODO.bulk' + String(i).padStart(2, '0') + '.md', 'x' + i + '\n');
  const long = await w.go({ class: 'ledger' });
  assert.equal(long.preview.actions.length, 47);
  assert.equal(long.lines.filter((l) => l.startsWith('add ')).length, 40);
  assert.match(long.lines.join('\n'), /\.\.\. and 7 more; in all 47 \(47 ledger\)/);
  assert.match(long.next, /--class ledger/);
});

test('a classes file replaces the defaults, and two roots that would share a repository path are refused', async (t) => {
  const w = await world(t);
  const classes = path.join(w.base, 'classes.json');
  writeFileSync(classes, JSON.stringify({ memos: ['notes/*.md'] }));
  const out = await w.go({ classes });
  assert.match(out.lines.join('\n'), /add alpha\/notes\/ideas\.md \(memos\)/);
  assert.ok(!out.lines.join('\n').includes('TODO'));
  writeFileSync(classes, '{"a": "not a list"}');
  await assert.rejects(w.go({ classes }), /list of patterns/);
  const twin = path.join(w.base, 'twin');
  mkdirSync(path.join(twin, 'alpha'), { recursive: true });
  await git(path.join(twin, 'alpha'), 'init', '--quiet');
  await assert.rejects(w.go({ root: [w.root, twin] }), /both hold alpha/);
});
