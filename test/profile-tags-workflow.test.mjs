// The workflow a profile repository carries (templates/tag-commits.yml).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { main } from '../bin/agenv.mjs';
import { SEOUL, at, world } from './helpers/profile-tags.mjs';

// The file a profile repository copies to .github/workflows/: the trigger of agenv tags sync, holding no rule of its own.
test('the shipped workflow can move to a self-hosted runner and leaves no profile checkout on it', () => {
  // A profile repository holds secrets, and a private one whose hosted minutes are blocked runs on a machine of its own
  // (RUNNER_MODE=self-hosted, as repokit's runner.mjs sets it); that machine keeps its work folder between jobs.
  const file = readFileSync(new URL('../templates/tag-commits.yml', import.meta.url), 'utf8');
  assert.match(file, /^ {4}runs-on: \$\{\{ vars\.RUNNER_MODE == 'self-hosted' && fromJSON\('\["self-hosted","Linux"\]'\) \|\| 'ubuntu-latest' \}\}$/m, 'hosted unless the repository sets RUNNER_MODE=self-hosted');
  const steps = file.split(/\n {6}- /).slice(1);
  const last = steps.at(-1);
  assert.match(last, /^name: [^\n]+\n {8}if: always\(\)\n/, 'the last step runs whatever the earlier steps did');
  assert.match(last, /rm -rf "\$GITHUB_WORKSPACE"/, 'it removes the checkout');
  assert.match(last, /sync\.json/, 'and the preview the sync step wrote');
});

test('the shipped workflow runs sync on every push to the default branch, one run after another, and its two commands work as written', { timeout: 120_000 }, async (t) => {
  const file = readFileSync(new URL('../templates/tag-commits.yml', import.meta.url), 'utf8');
  assert.match(file, /^on:\n {2}push:\n {4}branches: \['\*\*'\]\n {2}workflow_dispatch:\n/m, 'every push, and a run by hand');
  assert.match(file, /^ {4}if: github\.ref_name == github\.event\.repository\.default_branch$/m, 'only the default branch, whatever its name');
  assert.match(file, /^permissions:\n {2}contents: write\n/m);
  assert.match(file, /^concurrency:\n {2}group: [a-z-]+\n {2}cancel-in-progress: false\n/m, 'one queue that is never cancelled');
  assert.match(file, /uses: actions\/checkout@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}fetch-depth: 0\n/, 'the whole history');
  assert.match(file, /uses: actions\/setup-node@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}node-version: 24\n/);
  // Each command, the words after npx -y show-me-the-env@latest up to a redirection, run through agenv itself with
  // the profile checkout for . and the digest the preview printed for the shell variable.
  const commands = [...file.matchAll(/npx -y show-me-the-env@latest ([^>\n]+)/g)].map((m) => m[1].trim().split(/\s+/));
  assert.deepEqual(commands.map((c) => c.join(' ')), ['tags sync --data-root . --json', 'tags sync --data-root . --approve "$digest"']);
  assert.ok(file.includes('.preview.digest'), 'the digest is read where the preview prints it');
  const w = world(t, { snapshotTags: { timeZone: SEOUL } });
  const head = w.commit('chore(ignored): keep the notes', at('2026-12-11T12:11:57'));
  w.push();
  const run = (words, digest) => main(words.map((x) => (x === '.' ? w.dir : x === '"$digest"' ? digest : x)), w.env);
  const preview = await run(commands[0]);
  assert.equal(preview.exitCode, 3, preview.text);
  const digest = JSON.parse(preview.text).preview.digest;
  const done = await run(commands[1], digest);
  assert.equal(done.exitCode, 0, done.text);
  assert.equal(w.git(w.dir, ['--git-dir', w.remote, 'rev-parse', 'v26.1211.121157^{commit}']), head);
  assert.equal((await run(commands[0])).exitCode, 0, 'the next push finds nothing left to do');
});
