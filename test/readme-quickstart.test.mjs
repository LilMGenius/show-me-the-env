import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { quickstart } from './cases/release-docs.mjs';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('the quickstart tells readers to save, transfer, then load on a different machine', () => {
  const section = readme.split(/^## Quickstart\s*$/m)[1]?.split(/^## /m)[0] ?? '';
  const phases = [...section.matchAll(/^### (.+)\r?$/gm)];
  assert.deepEqual(phases.map((match) => match[1]), [
    'On the source machine', 'Transfer the profile', 'On the destination machine',
  ]);
  const source = section.slice(phases[0].index, phases[1].index);
  const transfer = section.slice(phases[1].index, phases[2].index);
  const destination = section.slice(phases[2].index);
  assert.match(source, /^agenv save .* --approve <digest>$/m);
  assert.doesNotMatch(source, /^agenv load\b/m);
  assert.match(transfer, /clone it on the destination/);
  assert.match(destination, /^agenv load .* --approve <digest>$/m);
  assert.doesNotMatch(destination, /^agenv save\b/m);
});

test('the QA runner follows every shell block in the quickstart, but no later section', () => {
  const example = [
    '## Quickstart', '', '### Source', '```sh', 'agenv save', '```', '',
    '### Destination', '```sh', 'agenv load', '```', '',
    '## Other commands', '```sh', 'agenv doctor', '```', '',
  ].join('\n');
  assert.deepEqual(quickstart(example), [['save'], ['load']]);
});
