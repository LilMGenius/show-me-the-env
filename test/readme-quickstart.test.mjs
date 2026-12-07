import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { quickstart } from './cases/release-docs.mjs';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const quickstartSection = readme.split(/^## Quickstart\s*$/m)[1]?.split(/^## /m)[0] ?? '';

test('the quickstart assigns each command to the source or the destination', () => {
  const phases = quickstartSection.split(/^### (.+)$/m);
  assert.deepEqual(phases.filter((_, index) => index % 2), [
    'On the source machine', 'Transfer the profile', 'On the destination machine',
  ]);
  const commands = (body) => quickstart(`## Quickstart\n${body}`).map(([name]) => name);
  assert.deepEqual(commands(phases[2]), ['doctor', 'init', 'init', 'save', 'save']);
  assert.deepEqual(commands(phases[4]), []);
  assert.deepEqual(commands(phases[6]), ['load', 'load', 'ui']);
  assert.equal(quickstart(readme).length, 8);
});
