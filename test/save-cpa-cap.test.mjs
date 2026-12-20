import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareSave } from '../src/profiles/save.mjs';

// agenv save is the one capture of a profile, so the rule the PowerShell snapshot script kept for
// CLIProxyAPI moved here: a payload override at or below the default it matches lowers every client's output
// cap, and such a config.yaml is refused, never saved.
const CAPPED = ['port: 8317', 'payload:', '  default:', '    - models:', '        - name: "*"', '      params:', '        "max_tokens": 32000', '  override:', '    - models:', '        - name: "gpt-*"', '      params:', '        max_tokens: 24', 'debug: false', ''].join('\n');
const RAISED = CAPPED.replace('max_tokens: 24', 'max_tokens: 64000');

function world(t, yaml) {
  const base = mkdtempSync(path.join(os.tmpdir(), 'agenv-cpacap-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, 'home');
  const dataRoot = path.join(base, '.agenv');
  mkdirSync(path.join(home, 'cpa'), { recursive: true });
  mkdirSync(dataRoot, { recursive: true });
  writeFileSync(path.join(home, 'cpa', 'config.yaml'), yaml);
  const profile = { files: [{ repo: 'configs/cli-proxy-api/config.yaml', live: '{HOME}/cpa/config.yaml' }] };
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify(profile));
  return { dataRoot, profile, home };
}

test('save refuses a CLIProxyAPI config whose payload override lowers max_tokens, and the save cannot be committed', async (t) => {
  const p = await prepareSave(world(t, CAPPED));
  assert.equal(p.preview.blocked, true);
  assert.deepEqual(p.preview.refused.map((r) => r.repo), ['configs/cli-proxy-api/config.yaml']);
  assert.match(p.preview.refused[0].reason, /max_tokens 24 does not exceed the matched default 32000/);
});

test('save takes a CLIProxyAPI config whose override raises the cap', async (t) => {
  const p = await prepareSave(world(t, RAISED));
  assert.equal(p.preview.blocked, false);
  assert.deepEqual(p.preview.changes.map((c) => c.path), ['configs/cli-proxy-api/config.yaml']);
});

