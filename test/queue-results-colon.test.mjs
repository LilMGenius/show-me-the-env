import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { collectResult } from '../src/machines/queue-results.mjs';

const name = 'unit-one';
for (const [line, accepted] of [
  ['DONE unit-one: summary', true],
  ['DONE unit-one.', true],
  ['DONE unit-one, summary', true],
  ['DONE other-name', false],
  ['DONE unit-one.extra', false],
]) {
  test(`collectResult ${accepted ? 'publishes' : 'rejects'} STATUS ending in ${line}`, async (t) => {
    const resultsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenv-result-test-'));
    t.after(() => fs.rmSync(resultsDir, { recursive: true, force: true }));
    const status = `In progress\r\n${line}\r\n`;
    const io = {
      fetchEnded: async (fleet) => {
        const work = path.join(fleet.resultsDir, name, 'work');
        fs.mkdirSync(work, { recursive: true });
        fs.writeFileSync(path.join(work, 'STATUS.md'), status);
        return { last: '' };
      },
    };

    const result = await collectResult({ fleet: { resultsDir }, io, runner: {}, name });

    const published = path.join(resultsDir, name);
    if (accepted) {
      assert.equal(result.rejected, undefined);
      assert.equal(fs.readFileSync(path.join(published, 'work', 'STATUS.md'), 'utf8'), status);
    } else {
      assert.match(result.rejected ?? '', /^result names another unit\b/);
      assert.equal(fs.existsSync(published), false);
    }
  });
}
