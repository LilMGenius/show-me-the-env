// What a reader does by pasting the Quickstart's lines in order: nothing is written before its preview, an
// approval approves the preview just shown, and the machine a profile is saved on is never the block that
// loads it. The wording, the section names and how many commands there are may change freely.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { quickstart } from './cases/release-docs.mjs';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

// Each fenced block is one sitting at one machine; its commands keep the order a reader pastes them in.
const sittings = (text) => ((text.split(/^## Quickstart\s*$/m)[1] ?? '').split(/^## /m)[0].match(/^```sh\r?\n[\s\S]*?^```/gm) ?? [])
  .map((block) => quickstart('## Quickstart\n' + block));

function orderProblems(blocks) {
  const problems = [];
  let shown = null;
  for (const args of blocks.flat()) {
    const at = args.indexOf('--approve');
    const command = args.filter((_, i) => at < 0 || (i !== at && i !== at + 1)).join(' ');
    if (at >= 0 && command !== shown) problems.push('approved without its own preview just before: ' + args.join(' '));
    shown = at < 0 ? command : null;
  }
  for (const block of blocks) {
    const names = block.map(([name]) => name);
    if (names.includes('save') && names.includes('load')) problems.push('one block saves and loads, so the source is its own destination');
  }
  const order = blocks.flat().map(([name]) => name);
  if (order.includes('load') && order.lastIndexOf('save') > order.indexOf('load')) problems.push('a load comes before the save it restores');
  return problems;
}

test('every quickstart approval follows its own preview, and saving and loading are two machines', () => {
  const blocks = sittings(readme);
  assert.ok(blocks.flat().some((args) => args.includes('--approve')), 'the quickstart approves something');
  assert.deepEqual(orderProblems(blocks), []);
});

test('a reader with no setup of their own reaches a published environment before backing one up', () => {
  const steps = sittings(readme).flat();
  const at = (name, approve = false) => steps.findIndex((args) => args[0] === name && args.includes('--approve') === approve);
  const path = [at('catalog'), at('adopt'), at('adopt', true), at('follow'), at('save')];
  assert.ok(path.every((i) => i >= 0), 'missing a step of catalog, adopt, approve, follow, save: ' + path);
  assert.deepEqual(path, path.toSorted((a, b) => a - b));
  const shipped = JSON.parse(readFileSync(new URL('../profiles/index.json', import.meta.url), 'utf8')).profiles.map((p) => p.id);
  for (const args of steps.filter((a) => a.includes('--profile'))) assert.ok(shipped.includes(args[args.indexOf('--profile') + 1]), 'the catalog ships no ' + args.join(' '));
});

test('the order check catches an approval with no preview, another folder approved and one machine for both', () => {
  const save = ['save', '--data-root', '~/a'], load = ['load', '--data-root', '~/a'], digest = ['--approve', '<digest>'];
  assert.deepEqual(orderProblems([[save, [...save, ...digest]], [load, [...load, ...digest]]]), []);
  assert.equal(orderProblems([[[...save, ...digest], save]]).length, 1);
  assert.equal(orderProblems([[save, ['save', '--data-root', '~/b', ...digest]]]).length, 1);
  assert.equal(orderProblems([[save, [...save, ...digest], load, [...load, ...digest]]]).length, 1);
  assert.equal(orderProblems([[load, [...load, ...digest]], [save, [...save, ...digest]]]).length, 1);
});
