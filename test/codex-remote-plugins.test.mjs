// The codexPlugins lists against the two catalogs Codex reports.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { planLists, readLists } from '../src/profiles/lists.mjs';
import { fakeCommand } from './fixtures/fake-manager.mjs';
import { machine, put } from './helpers/restore.mjs';

const remote = 'notes@openai-curated-remote';
const local = 'desk@fixture';
const plugins = { codexPlugins: { marketplace: [local], marketplaces: { fixture: 'example/kit' }, remote: [remote] } };

function codex(t, body) {
  const ctx = machine(t);
  const bin = path.join(ctx.home, 'bin');
  fakeCommand(bin, 'codex', body);
  ctx.env.PATH = bin + path.delimiter + path.dirname(process.execPath);
  put(path.join(ctx.env.CODEX_HOME, 'auth.json'), {});
  return ctx;
}

test('Codex save and load use the installed ids of both catalogs', async (t) => {
  const installed = [local, remote].map((pluginId) => ({ pluginId, installed: true }));
  const ctx = codex(t, 'console.log(JSON.stringify(' + JSON.stringify({ installed }) + '))');
  assert.deepEqual((await readLists({ profile: plugins, ctx })).values, { 'codexPlugins.remote': [remote] });
  assert.deepEqual((await planLists({ profile: plugins, ctx })).desired, []);
});

test('Codex missing or malformed inventory never clears remote settings or authorizes installs', async (t) => {
  for (const text of ['{}', '{"installed":[{}]}', 'broken']) {
    const ctx = codex(t, 'console.log(' + JSON.stringify(text) + ')');
    assert.deepEqual((await readLists({ profile: plugins, ctx })).values, {});
    assert.deepEqual((await planLists({ profile: plugins, ctx })).desired.map((d) => d.block?.code), ['list-unreadable', 'list-unreadable']);
  }
});

test('Codex partial success cannot erase remote installs when the account catalog fails', async (t) => {
  const ctx = codex(t, 'console.error("failed to list remote marketplace plugins"); console.log(\'{"installed":[]}\')');
  assert.deepEqual((await readLists({ profile: plugins, ctx })).values, {});
  const { desired } = await planLists({ profile: plugins, ctx });
  assert.equal(desired[0].block.code, 'list-unreadable');
  assert.equal(desired[1].inputs.item, local);
  assert.equal(desired[1].block, undefined);
});

test('Codex invalid catalog snapshots require recovery without exposing diagnostics', async (t) => {
  const ctx = codex(t, 'console.error("invalid local catalog snapshot, fixture detail"); process.exitCode = 1');
  const { desired } = await planLists({ profile: plugins, ctx });
  assert.equal(desired.length, 2);
  for (const d of desired) {
    assert.equal(d.block.code, 'list-unreadable');
    assert.match(d.block.reason, /codex plugin list --json/);
    assert.doesNotMatch(d.block.reason, /fixture detail/);
  }
});

test('Codex empty remote inventory is authoritative only after sign-in', async (t) => {
  const ctx = codex(t, 'console.log(JSON.stringify({ installed: [] }))');
  assert.deepEqual((await readLists({ profile: plugins, ctx })).values, { 'codexPlugins.remote': [] });
  rmSync(path.join(ctx.env.CODEX_HOME, 'auth.json'));
  assert.deepEqual((await readLists({ profile: plugins, ctx })).values, {});
  assert.equal((await planLists({ profile: plugins, ctx })).desired[0].block.code, 'person-step');
});
