// Which repositories and which ignored files a scan finds, by class and size.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CLASSES, globToRegExp, classOf, validateClasses } from '../src/ignored/classes.mjs';
import { scanRoots } from '../src/ignored/scan.mjs';
import { git, put, world } from './helpers/ignored.mjs';

test('a pattern with no slash matches a name at any depth, ** crosses folders and * does not', () => {
  assert.equal(globToRegExp('TODO*.md').test('a/b/TODO.x.md'), true);
  assert.equal(globToRegExp('TODO*.md').test('a/MYTODO.md'), false);
  assert.equal(globToRegExp('evidence/**').test('evidence/a/b.txt'), true);
  assert.equal(globToRegExp('evidence/**').test('x/evidence/a.txt'), false);
  assert.equal(globToRegExp('**/evidence/**').test('x/y/evidence/a.txt'), true);
  assert.equal(globToRegExp('notes/*.md').test('notes/a/b.md'), false);
  assert.deepEqual(classOf('notes/ideas.md', DEFAULT_CLASSES), 'notes');
  assert.equal(classOf('src/main.js', DEFAULT_CLASSES), null);
});

test('a leading slash anchors a bare name at the repository root, as in .gitignore, and the ledger class holds only root ledgers', () => {
  assert.equal(globToRegExp('/TODO*.md').test('TODO.mine.local.md'), true);
  assert.equal(globToRegExp('/TODO*.md').test('docs/TODO.mine.local.md'), false);
  assert.deepEqual(validateClasses({ mine: ['/TODO*.md'] }), { mine: ['/TODO*.md'] });
  assert.throws(() => validateClasses({ mine: ['//server/share/*.md'] }), /relative/);
  assert.equal(classOf('TODO.mine.local.md', DEFAULT_CLASSES), 'ledger');
  assert.equal(classOf('runs/evidence/TODO.copy.md', DEFAULT_CLASSES), 'evidence');
  assert.equal(classOf('docs/TODO.deep.md', DEFAULT_CLASSES), null);
  assert.equal(classOf('.re0/evidence/run/log.md', DEFAULT_CLASSES), 'work', 'text in a work folder is work, evidence or not');
  assert.equal(classOf('docs/.omo/plan.md', DEFAULT_CLASSES), null, 'a work folder is the one at the checkout root');
});

test('the search keeps main checkouts and worktrees on a branch, and never enters a scratch folder, a detached worktree or a checkout', async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'agenv-ignored-scope-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const root = path.join(base, 'work');
  const alpha = path.join(root, 'alpha');
  mkdirSync(alpha, { recursive: true });
  await git(alpha, 'init', '--quiet');
  put(alpha, '.gitignore', 'TODO*.md\ninner/\ndeep/\n');
  await git(alpha, 'add', '.gitignore');
  await git(alpha, '-c', 'user.name=Tester', '-c', 'user.email=tester@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '--no-verify', '-m', 'ignore rules');
  put(alpha, 'TODO.main.md', 'main ledger\n');
  put(alpha, 'deep/TODO.deep.md', 'a ledger-shaped file below the root\n');
  const inner = path.join(alpha, 'inner');
  mkdirSync(inner);
  await git(inner, 'init', '--quiet');
  put(inner, '.gitignore', 'TODO*.md\n');
  put(inner, 'TODO.inner.md', 'a ledger of a repository inside a checkout\n');
  put(inner, 'NOTES.inner.md', 'a note of a repository inside a checkout\n');
  await git(alpha, 'worktree', 'add', '--quiet', '-b', 'side', path.join(root, 'alpha-side'));
  put(path.join(root, 'alpha-side'), 'TODO.side.md', 'ledger of a worktree on a branch\n');
  await git(alpha, 'worktree', 'add', '--quiet', '--detach', path.join(root, 'alpha-landing'));
  put(path.join(root, 'alpha-landing'), 'TODO.landing.md', 'ledger of a detached landing worktree\n');
  const scratch = path.join(root, 'alpha-copy.local');
  mkdirSync(scratch);
  await git(scratch, 'init', '--quiet');
  put(scratch, '.gitignore', 'TODO*.md\n');
  put(scratch, 'TODO.copy.md', 'ledger of a scratch clone\n');
  const ledgers = await scanRoots({ roots: [root], classes: { ledger: DEFAULT_CLASSES.ledger } });
  assert.deepEqual(ledgers.repos, ['alpha', 'alpha-side']);
  assert.deepEqual(ledgers.files.map((f) => f.repo + ':' + f.file).sort(), ['alpha-side:TODO.side.md', 'alpha:TODO.main.md'].sort());
  assert.equal(ledgers.left.notOnBranch, 1, 'the detached worktree is counted as left out');
  const notes = await scanRoots({ roots: [root], classes: { notes: ['NOTES*.md'] } });
  assert.deepEqual(notes.files, [], 'an ignored folder that is a repository of its own is never read as part of its parent');
});

test('a repository git cannot read fails the scan with its name instead of passing as empty', async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'agenv-ignored-broken-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  mkdirSync(path.join(base, 'work', 'broken', '.git'), { recursive: true });
  await assert.rejects(scanRoots({ roots: [path.join(base, 'work')], classes: DEFAULT_CLASSES }), /broken/);
});

test('the scan lists only ignored files of a chosen class, and says why it left the others out', async (t) => {
  const w = await world(t);
  put(w.beta, '.gitignore', 'TODO*.md\ndist/\n');
  put(w.beta, 'dist/NOTES.md', 'a folder of notes that no manifest claims\n');
  const found = await scanRoots({ roots: [w.root], classes: DEFAULT_CLASSES });
  assert.deepEqual(found.files.map((f) => f.repo + ':' + f.file + ':' + f.class), ['alpha:TODO.mine.md:ledger', 'alpha:evidence/run1/log.txt:evidence', 'alpha:notes/ideas.md:notes', 'group/beta:TODO.b.md:ledger', 'group/beta:dist/NOTES.md:notes'].sort((a, b) => a.localeCompare(b)));
  assert.deepEqual(found.left, { rebuildable: { 'dependencies a package manager installs again': 1, 'build output the project makes again': 1 }, secretShaped: 2, notText: 1, tooLarge: 1, pathTooLong: 0, unsettled: 0, overCap: 0, notOnBranch: 0 });
  assert.match((await w.go({})).lines.join('\n'), /left out: .*1 build output the project makes again/);
  assert.deepEqual(found.repos, ['alpha', 'group/beta']);
  assert.equal((await scanRoots({ roots: [w.root], classes: { ledger: DEFAULT_CLASSES.ledger } })).files.length, 2);
});

// On 2026-12-15 the leader's two largest done ledgers (8.27 MiB and 5.51 MiB) sat in no profile and on no runner, while every smaller
// ledger did: the size limit meant for dumps below a repository's root also took ledgers at the root, which no machine can rebuild.
test('a ledger at the root past the size limit of other files is copied, and one past the ledger ceiling is named, never dropped unseen', async (t) => {
  const w = await world(t);
  put(w.alpha, 'TODO.done.md', 'closed entry\n'.repeat(250_000));
  const found = await scanRoots({ roots: [w.root], classes: DEFAULT_CLASSES });
  assert.ok(found.files.some((f) => f.repo === 'alpha' && f.file === 'TODO.done.md'), 'a 3.2 MB ledger at the root is kept');
  assert.equal(found.left.tooLarge, 1, 'the dump below the root is still left out');
  assert.deepEqual(found.refused, []);
  const preview = await w.go({});
  assert.match(preview.lines.join('\n'), /add alpha\/TODO\.done\.md \(ledger\)/);
  const tight = await scanRoots({ roots: [w.root], classes: DEFAULT_CLASSES, ledgerMax: 1024 * 1024 });
  assert.deepEqual(tight.refused.map((r) => r.repo + '/' + r.file + ' ' + r.bytes), ['alpha/TODO.done.md 3250000']);
  assert.match(tight.refused[0].line, /alpha\/TODO\.done\.md .*not copied/);
  assert.ok(!tight.files.some((f) => f.file === 'TODO.done.md'));
});
test('the work class keeps the text under .omo and .re0 at a checkout root, and never media, archives, dependencies, secrets or dumps', async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'agenv-ignored-work-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const root = path.join(base, 'work');
  const alpha = path.join(root, 'alpha');
  mkdirSync(alpha, { recursive: true });
  await git(alpha, 'init', '--quiet');
  put(alpha, '.gitignore', '.omo/\n.re0/\nTODO*.md\n');
  put(alpha, 'TODO.local.md', 'ledger\n');
  const kept = ['.omo/plans/plan.md', '.omo/runs/today/result.json', '.omo/runs/today/events.jsonl', '.omo/runs/today/report.html', '.omo/runs/today/out.txt', '.omo/runs/today/table.csv', '.re0/memo.md'];
  for (const rel of kept) put(alpha, rel, 'kept ' + rel + '\n');
  for (const name of ['shot.png', 'clip.mp4', 'sound.wav', 'bundle.zip', 'backup.tar']) put(alpha, '.omo/runs/today/' + name, 'not a text kind\n');
  put(alpha, '.omo/runs/today/node_modules/pkg/README.md', 'dependency\n');
  put(alpha, '.re0/clone/.git/HEAD', 'ref: refs/heads/main\n');
  put(alpha, '.re0/clone/notes.md', 'a note of a repository of its own\n');
  put(alpha, '.omo/secrets/keys.md', 'no key in this text\n');
  put(alpha, '.re0/credential-check/notes.md', 'no key in this text either\n');
  put(alpha, '.omo/runs/today/.env.local.txt', 'A=1\n');
  put(alpha, '.omo/runs/today/leak.txt', 'AKIA' + 'ABCDEFGHIJKLMNOP' + '\n');
  put(alpha, '.omo/runs/today/dump.txt', 'x'.repeat(2 * 1024 * 1024 + 1));
  put(alpha, '.omo/runs/today/blob.txt', 'a\0b');
  const found = await scanRoots({ roots: [root], classes: { ledger: DEFAULT_CLASSES.ledger, work: DEFAULT_CLASSES.work } });
  assert.deepEqual(found.files.map((f) => f.file + ':' + f.class).sort(), ['TODO.local.md:ledger', ...kept.map((rel) => rel + ':work')].sort());
  assert.deepEqual(found.left, { rebuildable: { 'dependencies a package manager installs again': 1 }, secretShaped: 4, notText: 1, tooLarge: 1, pathTooLong: 0, unsettled: 0, overCap: 0, notOnBranch: 0 });
  assert.deepEqual(found.capped, []);
});

test('below the root the cap keeps the shallowest and newest files, drops the largest past its size, names them and reads no deeper', async (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'agenv-ignored-cap-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const root = path.join(base, 'work');
  const alpha = path.join(root, 'alpha');
  mkdirSync(alpha, { recursive: true });
  await git(alpha, 'init', '--quiet');
  put(alpha, '.gitignore', '.omo/\n.re0/\nTODO*.md\n');
  put(alpha, 'TODO.local.md', 'a root ledger, larger than the whole cap and never cut\n');
  const aged = (rel, bytes, minutesAgo) => {
    put(alpha, rel, 'x'.repeat(bytes));
    const when = new Date(Date.now() - minutesAgo * 60_000);
    utimesSync(path.join(alpha, rel), when, when);
  };
  aged('.omo/new.md', 12, 10);
  aged('.re0/mid.md', 8, 20);
  aged('.omo/old.md', 10, 30);
  aged('.re0/oldest.md', 20, 40);
  aged('.omo/deep/deeper.md', 1, 1);
  aged('.omo/deep/more/deepest.md', 1, 1);
  const found = await scanRoots({ roots: [root], classes: { ledger: DEFAULT_CLASSES.ledger, work: DEFAULT_CLASSES.work }, cap: { files: 3, bytes: 25 } });
  assert.deepEqual(found.files.map((f) => f.file).sort(), ['.omo/old.md', '.re0/mid.md', 'TODO.local.md'].sort());
  assert.equal(found.left.overCap, 2);
  assert.deepEqual(found.capped, [{ repo: 'alpha', kept: 2, keptBytes: 18, left: 2, leftBytes: 32, largest: [{ file: '.re0/oldest.md', bytes: 20 }, { file: '.omo/new.md', bytes: 12 }], unread: 1, depth: 2 }]);
});

test('the cap names what it left out, and a copy the scan no longer keeps leaves the profile and its manifest', async (t) => {
  const w = await world(t);
  put(w.alpha, '.gitignore', 'TODO*.md\nevidence/\nnotes/\nnode_modules/\ndist/\n.env\n.omo/\n');
  const mib = 1024 * 1024;
  for (let i = 1; i <= 8; i++) put(w.alpha, '.omo/run' + i + '.txt', String(i).repeat(Math.floor(1.9 * mib)));
  const first = await w.go({ class: 'ledger,work' });
  assert.equal(first.preview.actions.filter((a) => a.class === 'work').length, 8);
  assert.equal((await w.go({ class: 'ledger,work', approve: first.preview.digest })).exitCode, 0);
  put(w.alpha, '.omo/run8.txt', '8'.repeat(Math.floor(1.99 * mib)));
  put(w.alpha, '.omo/run9.txt', '9'.repeat(Math.floor(1.5 * mib)));
  const second = await w.go({ class: 'ledger,work' });
  assert.deepEqual(second.preview.actions.map((a) => a.action + ' ' + a.path).sort(), ['add alpha/.omo/run9.txt', 'drop alpha/.omo/run8.txt']);
  assert.match(second.lines.join('\n'), /cap alpha: kept 8 file\(s\) \(14\.8 MiB\) below its root; left out 1 \(2\.0 MiB\), the largest first: \.omo\/run8\.txt \(2\.0 MiB\)/);
  assert.equal(second.preview.capped[0].line, second.lines.find((l) => l.startsWith('cap alpha: ')), 'the JSON preview carries the line ignored-sync logs');
  const done = await w.go({ class: 'ledger,work', approve: second.preview.digest });
  assert.equal(done.exitCode, 0, done.lines.join('\n'));
  assert.match(done.lines.join('\n'), /dropped alpha\/\.omo\/run8\.txt/);
  assert.equal(existsSync(path.join(w.profile, 'ignored', 'alpha', '.omo', 'run8.txt')), false);
  const listed = JSON.parse(readFileSync(path.join(w.profile, 'ignored', 'manifest.json'), 'utf8')).files.map((f) => f.path);
  assert.equal(listed.includes('alpha/.omo/run8.txt'), false);
  assert.equal(listed.includes('alpha/.omo/run9.txt'), true);
  const ledgersOnly = await w.go({ class: 'ledger' });
  assert.equal(ledgersOnly.exitCode, 0, 'a run of other classes leaves the work copies alone: ' + ledgersOnly.lines.join('\n'));
});
