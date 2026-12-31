// The documents this repository ships hold together on a clean clone: each fits the size its hosts read whole, and every
// link between them opens the file and the section it names, so a section that moves takes its readers along.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { markdownBudget } from '../scripts/markdown-budget.mjs';
import { strayLinks } from './cases/release-docs.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HERE = /^https:\/\/github\.com\/LilMGenius\/show-me-the-env\/blob\/main\//;

// Text outside fenced blocks, where a # line is a heading and a link is a link.
function prose(text) {
  let fence = null;
  return text.split(/\r?\n/).filter((line) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) { fence = fence ? null : mark; return false; }
    return !fence;
  });
}

// GitHub's heading anchors: lower case, punctuation dropped, spaces to hyphens, a repeat numbered.
function anchors(text) {
  const out = new Set(), seen = new Map();
  for (const line of prose(text)) {
    for (const [, id] of line.matchAll(/<a id="([^"]+)"/g)) out.add(id);
    const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1];
    if (!heading) continue;
    const slug = heading.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '').replaceAll(' ', '-');
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    out.add(n ? slug + '-' + n : slug);
  }
  return out;
}

export function brokenLinks(files, read, exists) {
  const broken = [];
  for (const file of files) {
    for (const [, raw] of prose(read(file)).join('\n').replace(/(`+)(?!`)[\s\S]+?\1(?!`)/g, '``').matchAll(/\]\(([^)\s]+)\)/g)) {
      const own = HERE.test(raw);
      if (!own && /^(?:[a-z][\w+.-]*:|\/\/)/i.test(raw)) continue;
      const [target, anchor] = raw.replace(HERE, '').split('#');
      const to = target ? path.posix.normalize(own ? target : path.posix.join(path.posix.dirname(file), target)) : file;
      if (!exists(to)) broken.push(file + ' links ' + raw + ', which is not in the repository');
      else if (anchor && /\.md$/.test(to) && !anchors(read(to)).has(anchor)) broken.push(file + ' links ' + raw + ', and ' + to + ' has no such section');
    }
  }
  return broken;
}

// The rules of references/architecture.md that name no module, or neither a test nor the person who reads for them.
export function unheldRules(text) {
  const table = text.split(/^## /m).find((part) => part.startsWith('Rules every feature keeps')).split(/\r?\n/).filter((line) => line.startsWith('| ')).slice(2);
  return table.filter((line) => {
    const [, owner, held] = line.slice(2, -2).split(' | ');
    return !/\]\([^)]+\)/.test(owner) || !(/\]\([^)]+\.test\.mjs\)/.test(held) || held === 'read by a person');
  }).map((line) => line.slice(2).split(' | ')[0]);
}

test('every rule of the architecture page names its module and the test that holds it', () => {
  const page = readFileSync(path.join(ROOT, 'references/architecture.md'), 'utf8');
  assert.deepEqual(unheldRules(page), []);
  const planted = page.replace('| Rule | Held by | Test |\n| --- | --- | --- |', '$&\n| No test | [a](../src/roots.mjs) | see the docs |\n| No module | everyone | [a](../test/roots.test.mjs) |\n| By eye | [a](../src/roots.mjs) | read by a person |');
  assert.deepEqual(unheldRules(planted), ['No test', 'No module']);
});

test('every tracked document fits its size budget', () => {
  assert.deepEqual(markdownBudget(ROOT).notes, []);
});

test('every link between documents opens the file and section it names', () => {
  const files = execFileSync('git', ['-C', ROOT, 'ls-files', '--', '*.md'], { encoding: 'utf8', windowsHide: true }).split('\n').filter(Boolean);
  assert.deepEqual(brokenLinks(files, (f) => readFileSync(path.join(ROOT, f), 'utf8'), (f) => existsSync(path.join(ROOT, f))), []);
});

test('public documents cite a public page and refuse what a stranger could not open', () => {
  const text = ['https://example.com/licence#terms', 'install.md#install-routes', 'https://github.com/LilMGenius', 'https://github.com/someone/other-repo', 'https://raw.githubusercontent.com/someone/other/main/x.md', 'http://example.com/x', 'file:///srv/notes.md', '//host/share/x.md', '../../elsewhere/x.md', 'gone.md'].map((l) => '[x](' + l + ')').join('\n');
  assert.deepEqual(strayLinks([{ rel: 'references/sample.md', text }], 'https://github.com/LilMGenius').map((b) => b.link), ['https://github.com/someone/other-repo', 'https://raw.githubusercontent.com/someone/other/main/x.md', 'http://example.com/x', 'file:///srv/notes.md', '//host/share/x.md', '../../elsewhere/x.md', 'gone.md']);
});

test('the link check names a missing file and a section that moved, and reads past code', () => {
  const docs = { 'a.md': '# A\n[b](docs/b.md#kept) [gone](docs/c.md) [moved](docs/b.md#moved) `[code](x.md)`\n```\n[fenced](y.md)\n```\n', 'docs/b.md': '## Kept\n[up](../a.md#a) [web](https://example.com/z.md)\n' };
  assert.deepEqual(brokenLinks(Object.keys(docs), (f) => docs[f], (f) => f in docs), [
    'a.md links docs/c.md, which is not in the repository',
    'a.md links docs/b.md#moved, and docs/b.md has no such section',
  ]);
});
