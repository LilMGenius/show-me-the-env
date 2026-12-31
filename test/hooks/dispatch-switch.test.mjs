import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { codexDrift, watchCodex } from '../../src/hooks/codex-upkeep.mjs';
import { declaredHooks } from '../../src/hooks/dispatch-plan.mjs';
import { syncDispatch, turnOffDispatch } from '../../src/hooks/dispatch-switch.mjs';
import { declarationHash, readApprovals } from '../../src/hooks/dispatch-trust.mjs';

const PLUGIN = 'demo@market:hooks/a.json:pre_tool_use:0:0';
const OFF_BY_PERSON = 'demo@market:hooks/a.json:stop:0:0';

// A Codex home and a stand-in for Codex's app server that keeps hook state as Codex does. Approving is the test's act alone.
function setup(t) {
  const codexHome = mkdtempSync(join(tmpdir(), 'agenv-switch-'));
  t.after(() => rmSync(codexHome, { recursive: true, force: true }));
  const hooksFile = join(codexHome, 'hooks.json');
  const OWN = hooksFile + ':user_prompt_submit:0:0';
  const root = join(codexHome, 'plugins/cache/market/demo/1.0.0');
  for (const dir of ['.codex-plugin', 'hooks']) mkdirSync(join(root, dir), { recursive: true });
  const command = (name) => ({ hooks: [{ type: 'command', command: 'node ' + name, timeout: 5 }] });
  writeFileSync(join(root, '.codex-plugin/plugin.json'), JSON.stringify({ hooks: ['./hooks/a.json'] }));
  writeFileSync(join(root, 'hooks/a.json'), JSON.stringify({ hooks: { PreToolUse: [command('guard')], Stop: [command('stop')] } }));
  writeFileSync(hooksFile, JSON.stringify({ hooks: { UserPromptSubmit: [command('own')] } }));
  const toml = '[plugins."demo@market"]\nenabled = true\n';
  writeFileSync(join(codexHome, 'config.toml'), toml);
  const state = { [PLUGIN]: { ok: true }, [OWN]: { ok: true }, [OFF_BY_PERSON]: { ok: true, enabled: false } };
  const servers = {};
  const writes = [];
  const asked = { lists: 0 };
  // The approvals as Codex keeps them in config.toml, which is all the watcher reads.
  const save = () => writeFileSync(join(codexHome, 'config.toml'), toml + Object.entries(state).map(([key, { ok, enabled }]) => '\n[hooks.state.' + JSON.stringify(key) + ']\n'
    + (enabled === undefined ? '' : 'enabled = ' + enabled + '\n') + (ok === undefined ? '' : 'trusted_hash = "sha256:' + (ok ? 'now' : 'earlier') + '"\n')).join(''));
  const list = () => [...declaredHooks(codexHome, toml)].map(({ key, hook, id }) => ({
    key, handlerType: hook.type === 'mcp_tool' ? 'mcpTool' : 'command', server: hook.server, async: false, sourcePath: hooksFile, pluginId: id.includes('@') ? id : null,
    enabled: state[key]?.enabled !== false, trustStatus: state[key]?.ok ? 'trusted' : state[key]?.ok === false ? 'modified' : 'untrusted',
  }));
  const codex = {
    async request(method, params) {
      if (method === 'hooks/list') { asked.lists++; return { data: [{ hooks: list() }] }; }
      if (method === 'config/read') return { config: { mcp_servers: servers } };
      assert.equal(method, 'config/batchWrite');
      for (const { keyPath, value } of params.edits) {
        writes.push({ keyPath, value });
        if (keyPath === 'hooks.state') for (const [key, entry] of Object.entries(value)) state[key] = { ...state[key], ...entry };
        else if (value === null) delete servers[keyPath.split('.')[1]];
        else servers[keyPath.split('.')[1]] = value;
      }
      save();
      return {};
    },
  };
  const source = join(codexHome, 'built.mjs');
  writeFileSync(source, '// server 1');
  const options = { codexHome, source, serverFile: join(codexHome, 'stable/server.mjs'), codex, ensure: async () => ({ port: 47600, key: 'secret' }), answers: async () => true };
  const approve = (count = Infinity) => {
    for (const h of list().filter((hook) => hook.handlerType === 'mcpTool').slice(0, count)) state[h.key] = { ...state[h.key], ok: true };
    save();
  };
  const off = () => Object.keys(state).filter((key) => state[key].enabled === false).sort();
  return { codexHome, hooksFile, OWN, options, approve, off, state, servers, writes, source, asked };
}

test('until a person approves the dispatcher nothing is switched off, and the answer says what to approve', async (t) => {
  const { options, off } = setup(t);
  const { state, lines } = await syncDispatch(options);
  assert.equal(state, 'waiting');
  assert.match(lines.join('\n'), /\/hooks/);
  assert.deepEqual(off(), [OFF_BY_PERSON]);
});

test('the server entry becomes the address of the server that answers, and stays as it was while none does', async (t) => {
  const { options, servers } = setup(t);
  const earlier = { command: process.execPath, args: [options.serverFile, options.codexHome], startup_timeout_sec: 120 };
  servers.agenv_hooks = earlier;
  await syncDispatch({ ...options, ensure: async () => null });
  assert.deepEqual(servers.agenv_hooks, earlier);
  await syncDispatch(options);
  assert.deepEqual(servers.agenv_hooks, { url: 'http://127.0.0.1:47600/mcp', http_headers: { 'x-agenv-key': 'secret' }, startup_timeout_sec: 120 });
});

test('once approved it takes every approved hook that is on, and never the one a person switched off', async (t) => {
  const { options, approve, off, OWN, codexHome } = setup(t);
  await syncDispatch(options);
  approve();
  assert.equal((await syncDispatch(options)).state, 'on');
  assert.deepEqual(off(), [OFF_BY_PERSON, PLUGIN, OWN].sort());
  assert.deepEqual(JSON.parse(readFileSync(join(codexHome, 'agenv-hooks/dispatch.json'), 'utf8')).switchedOff.sort(), [PLUGIN, OWN].sort());
});

test('a server that does not answer takes nothing', async (t) => {
  const { options, approve, off } = setup(t);
  await syncDispatch(options);
  approve();
  assert.equal((await syncDispatch({ ...options, answers: async () => false })).state, 'waiting');
  assert.deepEqual(off(), [OFF_BY_PERSON]);
});

test('a hook whose approval lapsed stays off in Codex, where it would fail before every run, and one approved again needs no further step', async (t) => {
  const { options, approve, off, state, OWN } = setup(t);
  await syncDispatch(options);
  approve();
  await syncDispatch(options);
  state[PLUGIN].ok = false;
  const { state: now, lines } = await syncDispatch(options);
  assert.equal(now, 'on');
  assert.match(lines.join('\n'), /1 .*\/hooks/);
  assert.deepEqual(off(), [OFF_BY_PERSON, PLUGIN, OWN].sort());
});

test('a hook Codex still runs although its approval lapsed is switched off too, and one never approved is left alone', async (t) => {
  const { options, approve, off, state, OWN } = setup(t);
  state[PLUGIN].ok = false;
  delete state[OWN].ok;
  await syncDispatch(options);
  approve();
  await syncDispatch(options);
  assert.deepEqual(off(), [OFF_BY_PERSON, PLUGIN].sort());
});

test('everything goes back to Codex when the dispatcher loses its own approval', async (t) => {
  const { options, approve, off, state, OWN, hooksFile } = setup(t);
  await syncDispatch(options);
  approve();
  await syncDispatch(options);
  for (const key of Object.keys(state)) if (key.startsWith(hooksFile) && key !== OWN) state[key].ok = false;
  assert.equal((await syncDispatch(options)).state, 'waiting');
  assert.deepEqual(off(), [OFF_BY_PERSON]);
});

test('a second run writes nothing, and a new server file replaces the old one without a new approval', async (t) => {
  const { options, approve, writes, source, hooksFile } = setup(t);
  await syncDispatch(options);
  approve();
  await syncDispatch(options);
  const [count, declared] = [writes.length, readFileSync(hooksFile, 'utf8')];
  writeFileSync(source, '// server 2');
  assert.equal((await syncDispatch(options)).state, 'on');
  assert.equal(writes.length, count);
  assert.equal(readFileSync(hooksFile, 'utf8'), declared);
  assert.equal(readFileSync(options.serverFile, 'utf8'), '// server 2');
});

// A repair that ran while a person was approving read "4 not approved" and gave every hook back, and nothing took them again (CASE-53).
test('hooks given back in the middle of an approval are taken again once it is complete, and Codex is asked only then', async (t) => {
  const { options, approve, off, OWN, codexHome, asked } = setup(t);
  await syncDispatch(options);
  approve(6);
  assert.equal((await syncDispatch(options)).state, 'waiting');
  const drift = () => codexDrift({ config: join(codexHome, 'config.toml'), cache: join(codexHome, 'plugins/cache') });
  const taken = [OFF_BY_PERSON, PLUGIN, OWN].sort();
  const pause = () => new Promise((done) => setTimeout(done, 100));
  const takenAgain = async (when) => {
    for (const until = Date.now() + 10_000; Date.now() < until && off().length < taken.length;) await pause();
    assert.deepEqual(off(), taken, when);
  };
  const lists = asked.lists;
  const stop = watchCodex({ every: 5, drift, repair: async () => (await syncDispatch(options)).lines, log: () => {} });
  try {
    await pause();
    assert.equal(asked.lists, lists, 'in the middle of the approval');
    assert.deepEqual(off(), [OFF_BY_PERSON]);

    approve();
    await takenAgain('right after the approval');
    await pause();
    assert.equal(asked.lists, lists + 1, 'read again after the approval');

    // A slower repair that had read the unfinished approval writes last.
    await syncDispatch({ ...options, answers: async () => false });
    await takenAgain('after a late repair gave them back');
  } finally {
    stop();
  }
});

test('the watcher sees nothing to take before a person turns the dispatcher on, after they turn it off, or while one of its hooks is off', async (t) => {
  const { options, approve, state, hooksFile, OWN, codexHome } = setup(t);
  const drift = () => codexDrift({ config: join(codexHome, 'config.toml'), cache: join(codexHome, 'plugins/cache') });
  approve();
  assert.deepEqual(drift(), []);
  await syncDispatch(options);
  approve();
  assert.equal(drift().length, 1);
  const dispatcher = Object.keys(state).find((key) => key.startsWith(hooksFile) && key !== OWN);
  state[dispatcher].enabled = false;
  approve();
  assert.deepEqual(drift(), []);
  state[dispatcher].enabled = true;
  approve();
  assert.equal(drift().length, 1);
  await turnOffDispatch(options);
  assert.deepEqual(drift(), []);
});

test('off puts back every hook, the hooks file and the server entry', async (t) => {
  const { options, approve, off, servers, hooksFile, codexHome } = setup(t);
  const before = JSON.parse(readFileSync(hooksFile, 'utf8'));
  await syncDispatch(options);
  approve();
  await syncDispatch(options);
  await turnOffDispatch(options);
  assert.deepEqual(off(), [OFF_BY_PERSON]);
  assert.deepEqual(JSON.parse(readFileSync(hooksFile, 'utf8')), before);
  assert.deepEqual(servers, {});
  assert.equal(existsSync(join(codexHome, 'agenv-hooks/dispatch.json')), false);
});

// A tool that could write an approval could approve itself (CASE-33), so the approvals Codex has stored are compared around every step.
test('it writes nothing about another hook but on or off, and leaves an unreadable hooks file alone', async (t) => {
  const { options, approve, writes, hooksFile, codexHome, state } = setup(t);
  state[PLUGIN].ok = false;
  const approvals = () => [...readApprovals(readFileSync(join(codexHome, 'config.toml'), 'utf8'))].flatMap(([key, { trusted_hash }]) => (trusted_hash ? [[key, trusted_hash]] : []));
  const keepsApprovals = async (step) => {
    approve(0);
    const before = approvals();
    await step(options);
    assert.deepEqual(approvals(), before, step.name);
  };
  await keepsApprovals(syncDispatch);
  approve();
  await keepsApprovals(syncDispatch);
  await keepsApprovals(turnOffDispatch);
  for (const { keyPath, value } of writes.filter((w) => w.keyPath === 'hooks.state')) for (const entry of Object.values(value)) assert.deepEqual(Object.keys(entry), ['enabled'], keyPath);
  writeFileSync(hooksFile, '{ broken');
  await assert.rejects(syncDispatch(options), /hooks\.json/);
  assert.equal(readFileSync(hooksFile, 'utf8'), '{ broken');
});
