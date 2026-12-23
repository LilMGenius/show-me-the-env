import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { modelAdvice } from '../src/profiles/model-advice.mjs';

function fixture(t, models) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agenv-models-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const write = (name, data) => {
    const file = path.join(home, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
  };
  write('.codex/config.toml', 'model_catalog_json = "opencodex-catalog.json"\n[agents]\ndefault_subagent_model = "old/alpha-2-1"');
  write('.codex/opencodex-catalog.json', { models });
  return { home, write, check: () => modelAdvice({ home, env: {} }) };
}

test('a saved model can disappear while its family survives on another provider', (t) => {
  const { home, write, check } = fixture(t, [
    { slug: 'new/alpha-2-9' }, { slug: 'new/alpha-2-10' },
    { slug: 'new/alpha-3', visibility: 'hide' }, { slug: 'new/alpha-fast-4' },
  ]);
  write('.opencodex/config.json', {
    injectionModel: 'new/alpha-2-9', subagentModels: ['old/beta-1'],
    disabledModels: ['old/disabled-1'], modelDiscovery: { knownModels: ['old/past-1'] },
    codexMainAccountHardLockFallback: { model: 'old/alpha-2-1' },
  });
  const result = check();
  assert.deepEqual(result.suggestions.map(s => [s.key, s.replacement]), [
    ['agents.default_subagent_model', 'new/alpha-2-10'],
    ['codexMainAccountHardLockFallback.model', 'new/alpha-2-10'],
    ['subagentModels[0]', null],
  ]);
  assert.match(readFileSync(path.join(home, '.codex/config.toml'), 'utf8'), /old\/alpha-2-1/);
});

test('check role overrides and image support, ignore prompt text and unrelated providers', (t) => {
  const { write, check } = fixture(t, [{ slug: 'old/alpha-2-1' }, { slug: 'new/beta-2', input_modalities: ['text'] }]);
  write('.codex/agents/one.toml', 'model = "old/beta-1"\ndeveloper_instructions = """\nmodel = "old/example"\n"""');
  write('.opencodex/config.json', { visionSidecar: { backend: 'routed', model: 'old/beta-1' } });
  write('.omo/omo.jsonc', { '[codex]': { agents: { two: { model: 'old/beta-1' } } }, '[opencode]': { model: 'other/model' } });
  const suggestions = check().suggestions;
  assert.equal(suggestions.length, 3);
  assert.equal(suggestions.find(s => s.key === 'visionSidecar.model').replacement, null);
  assert.equal(suggestions.filter(s => s.replacement === 'new/beta-2').length, 2);
});

test('incomplete catalogs never turn every model into a missing model', (t) => {
  const { write, check } = fixture(t, []);
  assert.equal(check().suggestions.length, 0);
  assert.equal(check().warnings.length, 1);
  write('.codex/opencodex-catalog.json', '{');
  assert.equal(check().warnings.length, 1);
  write('.codex/opencodex-catalog.json', { models: [{ slug: 'old/alpha-2-1' }] });
  assert.deepEqual(check(), { suggestions: [], warnings: [] });
});
