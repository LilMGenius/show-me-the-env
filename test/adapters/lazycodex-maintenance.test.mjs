import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { maintainMarketplace } from '../../adapters/lazycodex/adapter.mjs';

test('LazyCodex maintenance follows the official unpinned marketplace and only installs a changed version', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agenv-lazycodex-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const codex = path.join(home, '.codex');
  const market = path.join(home, 'market with spaces');
  const put = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const config = [
    '[marketplaces.sisyphuslabs]',
    'source_type = "git"',
    'source = "https://github.com/code-yeongyu/lazycodex.git"',
  ];
  const enable = ['[plugins."omo@sisyphuslabs"]', 'enabled = true'];
  const writeConfig = (ref = []) => put(path.join(codex, 'config.toml'), [...config, ...ref, ...enable].join('\n'));
  writeConfig();
  put(path.join(market, '.agents/plugins/marketplace.json'), { plugins: [{ name: 'omo', source: './plugins/omo' }] });
  put(path.join(market, 'plugins/omo/.codex-plugin/plugin.json'), { version: '5.1.165' });
  const profile = { tools: [{ id: 'lazycodex' }] };
  const ctx = { home, env: { CODEX_HOME: codex } };
  const calls = [];
  let version = '5.1.155';
  const execute = async (_context, argv) => {
    const cmd = argv.slice(2).join(' ');
    calls.push(cmd);
    let text = '';
    if (cmd === 'marketplace list') text = 'MARKETPLACE ROOT\nsisyphuslabs ' + market + '\n';
    if (cmd === 'list --json') text = JSON.stringify({ installed: [{ pluginId: 'omo@sisyphuslabs', installed: true, enabled: true, version }] });
    if (cmd === 'add omo@sisyphuslabs') version = '5.1.165';
    return { status: 'satisfied', text };
  };
  assert.match((await maintainMarketplace(profile, ctx, { execute })).lines[0], /refresh the official/);
  assert.deepEqual(calls, []);
  assert.match((await maintainMarketplace(profile, ctx, { apply: true, execute })).lines[0], /updated OMO from 5.1.155 to 5.1.165/);
  assert.equal(calls.filter((cmd) => cmd === 'add omo@sisyphuslabs').length, 1);
  assert.match((await maintainMarketplace(profile, ctx, { apply: true, execute })).lines[0], /5.1.165 is current/);
  assert.equal(calls.filter((cmd) => cmd === 'add omo@sisyphuslabs').length, 1);
  writeConfig(['ref = "v5.1.155"']);
  calls.length = 0;
  assert.match((await maintainMarketplace(profile, ctx, { apply: true, execute })).lines[0], /pinned to v5.1.155/);
  assert.deepEqual(calls, []);
});
