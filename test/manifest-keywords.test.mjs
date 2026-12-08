import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const { keywords } = read('../package.json');

for (const [name, getKeywords] of [
  ['Claude plugin', () => read('../.claude-plugin/plugin.json').keywords],
  ['Codex plugin', () => read('../.codex-plugin/plugin.json').keywords],
  ['Claude marketplace entry', () => read('../.claude-plugin/marketplace.json').plugins.find(({ source }) => source === './')?.keywords],
]) {
  test(`${name} publishes the package keyword list`, () => {
    assert.ok(Array.isArray(keywords) && keywords.length > 0, 'package.json must declare keywords');
    assert.equal(new Set(keywords).size, keywords.length, 'package.json keywords must be unique');
    assert.deepEqual(getKeywords(), keywords);
  });
}
