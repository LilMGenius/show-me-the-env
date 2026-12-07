import assert from 'node:assert/strict';
import { test } from 'node:test';
import { absoluteMarkdown, drift, render } from '../tools/llms-doc.mjs';

const base = 'https://raw.githubusercontent.com/example/product/main/';

test('the full text resolves destinations against each original source', () => {
  const input = [
    '[Parent](../README.md) [Section](#preview) ![Image](./capture.jpg)',
    '[Guide](<other guide.md> "Guide") [Already absolute](https://example.com/page)',
    '[record]: ../data.json "Record"',
    '`[Example](./example.md)` [Actual](./actual.md)',
    '```md',
    '[Copyable sample](./sample.md)',
    '```',
  ].join('\n');
  assert.equal(absoluteMarkdown(input, base + 'docs/guide.md'), [
    `[Parent](${base}README.md) [Section](${base}docs/guide.md#preview) ![Image](${base}docs/capture.jpg)`,
    `[Guide](<${base}docs/other%20guide.md> "Guide") [Already absolute](https://example.com/page)`,
    `[record]: ${base}data.json "Record"`,
    '`[Example](./example.md)`' + ` [Actual](${base}docs/actual.md)`,
    '```md',
    '[Copyable sample](./sample.md)',
    '```',
  ].join('\n'));
});

test('the public index and full text are byte-for-byte current', () => {
  const outputs = render();
  const links = [...outputs['llms.txt'].matchAll(/^- \[[^\]]+\]\((https:\/\/raw\.githubusercontent\.com\/[^)]+)\):/gm)].map((m) => m[1]);
  const included = [...outputs['llms-full.txt'].matchAll(/^Source: \[[^\]]+\]\(([^)]+)\)$/gm)].map((m) => m[1]);
  assert.ok(links.length > 0);
  assert.equal(new Set(links).size, links.length);
  assert.deepEqual(included, links);
  assert.deepEqual(drift(outputs), [], 'regenerate with node tools/llms-doc.mjs --write');
  assert.deepEqual(drift({ ...outputs, 'llms.txt': outputs['llms.txt'] + '\n' }), ['llms.txt']);
});
