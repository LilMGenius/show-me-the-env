import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { commentChecker, repairCommentChecker } from '../../adapters/lazycodex/comment-checker.mjs';
import { adapters } from '../../adapters/lazycodex/adapter.mjs';
import { applyOperation } from '../../src/lifecycle-apply.mjs';
import { planTools } from '../../src/tool-plan.mjs';
import { contentHash } from '../../src/hooks/dispatch-trust.mjs';

const name = '@code-yeongyu/comment-checker';
const version = '0.8.0';
const artifact = { version, integrity: 'sha512-' + Buffer.alloc(64).toString('base64'), resolved: 'https://registry.npmjs.org/' + name + '/-/comment-checker-' + version + '.tgz', hasInstallScript: true };
const reply = (text = '', status = 'satisfied') => ({ status, stdout: { text }, stderr: { text: '' }, exit: status === 'satisfied' ? 0 : 1 });

function fixture(t, { deny = false, policy = '', bundles = false, probeFails = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agenv comment checker '));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cache = path.join(home, '.codex', 'plugins', 'cache', 'sisyphuslabs', 'omo', '5.1.188');
  const component = path.join(cache, 'components', 'comment-checker');
  const put = (file, value) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o755 });
  };
  put(path.join(home, '.codex', 'config.toml'), '[marketplaces.sisyphuslabs]\nsource_type = "git"\nsource = "https://github.com/code-yeongyu/lazycodex"\nref = "v5.1.188"\n[plugins."omo@sisyphuslabs"]\nenabled = true\n');
  put(path.join(component, 'dist', 'cli.js'), '// fixture');
  put(path.join(component, 'package.json'), { optionalDependencies: { [name]: '^0.8.0' } });
  put(path.join(cache, 'package.json'), deny ? { allowScripts: { [name]: false } } : {});
  put(path.join(cache, 'package-lock.json'), { packages: { ['node_modules/' + name]: artifact } });
  const calls = [];
  const platform = process.platform;
  const filename = platform === 'win32' ? 'comment-checker.exe' : 'comment-checker';
  const ctx = { home, platform, env: {}, run: async ({ executable, args }) => {
    calls.push(['probe', executable, ...args]);
    assert.equal(fs.readFileSync(executable, 'utf8'), 'fixture executable');
    return reply('', probeFails ? 'failed' : 'satisfied');
  } };
  const execute = async (args, { cwd }) => {
    calls.push(args);
    if (args[1] === '--version') return reply('12.2.3');
    if (args.includes('ignore-scripts') && args.includes('config')) return reply('false');
    if (args.includes('allow-scripts')) return reply(policy);
    if (args[1] === 'ci') {
      assert.ok(args.includes('--ignore-scripts'));
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, 'package-lock.json'), 'utf8')).packages['node_modules/' + name], artifact);
      put(path.join(cwd, 'node_modules', name, 'package.json'), { name, version, scripts: { postinstall: 'node postinstall.js' } });
      if (bundles) put(path.join(cwd, 'node_modules', name, 'bin', filename), 'fixture executable');
      return reply();
    }
    assert.deepEqual(args.slice(3), ['--global=false', '--ignore-scripts', 'run', 'postinstall']);
    put(path.join(args[2], 'bin', filename), 'fixture executable');
    return reply();
  };
  return { cache, component, ctx, calls, execute };
}

test('load plans a repair for the pinned plugin when its own hook cannot resolve the executable', async (t) => {
  const f = fixture(t);
  const [adapter] = adapters;
  const seen = await adapter.detect(f.ctx);
  assert.equal(seen.route.version, '5.1.188');
  assert.match(seen.installIssue, /cannot resolve/);
  const plan = await planTools({ profile: { tools: [{ id: adapter.id, version: '5.1.188' }] }, registry: new Map([[adapter.id, adapter]]), ctx: f.ctx });
  assert.equal(plan[0].operation, 'repair');
  assert.equal(plan[0].preflight.status, 'planned');
  const fakeBin = path.join(f.ctx.home, 'bin');
  fs.mkdirSync(fakeBin);
  fs.writeFileSync(path.join(fakeBin, process.platform === 'win32' ? 'npm.exe' : 'npm'), '', { mode: 0o755 });
  f.ctx.env = { PATH: fakeBin, PATHEXT: '.EXE' };
  const runBinary = f.ctx.run;
  f.ctx.run = (command) => /^npm(?:\.exe)?$/i.test(path.basename(command.executable))
    ? f.execute(['npm', ...command.args], command) : runBinary(command);
  const result = await applyOperation(adapter, 'repair', f.ctx, { ...plan[0].inputs, version: plan[0].version });
  assert.equal(result.status, 'changed', result.summary);
  assert.equal((await adapter.detect(f.ctx)).installIssue, undefined);
});

test('repair scopes npm replay to the locked leaf and probes the plugin-local executable', async (t) => {
  const f = fixture(t, { policy: name + '@' + version });
  assert.equal(await repairCommentChecker(f.ctx, f.cache, { official: true, execute: f.execute }), true);
  assert.match(commentChecker(f.ctx, f.cache).binary, /comment-checker/);
  assert.equal(f.calls.filter((args) => args.includes('postinstall')).length, 1);
  assert.deepEqual(f.calls.at(-1), ['probe', commentChecker(f.ctx, f.cache).binary, '--help']);
  assert.equal(await repairCommentChecker(f.ctx, f.cache, { official: true, execute: f.execute }), false);
  assert.equal(f.calls.filter((args) => args.includes('postinstall')).length, 1);
});

test('repair leaves every byte of the plugin as it was, since Codex voids the approval of all its hooks otherwise', async (t) => {
  const f = fixture(t);
  const before = contentHash(f.cache);
  const during = [];
  const execute = async (args, options) => { during.push(contentHash(f.cache)); return f.execute(args, options); };
  assert.equal(await repairCommentChecker(f.ctx, f.cache, { official: true, execute }), true);
  assert.equal(contentHash(f.cache), before);
  assert.ok(during.length > 2 && during.every((hash) => hash === before));
  assert.ok(!commentChecker(f.ctx, f.cache).binary.startsWith(path.join(f.ctx.home, '.codex', 'plugins')));
});

test('a plugin update that locks another checker version replaces the one kept beside the cache', async (t) => {
  const f = fixture(t);
  await repairCommentChecker(f.ctx, f.cache, { official: true, execute: f.execute });
  const manifest = path.join(f.ctx.home, '.codex', 'node_modules', name, 'package.json');
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), version: '0.7.0' }));
  assert.match(commentChecker(f.ctx, f.cache).issue, /0\.7\.0.*0\.8\.0/);
  assert.equal(await repairCommentChecker(f.ctx, f.cache, { official: true, execute: f.execute }), true);
  assert.equal(JSON.parse(fs.readFileSync(manifest, 'utf8')).version, version);
});

test('explicit denial and a configured scoped trust list each prevent lifecycle replay', async (t) => {
  for (const options of [{ deny: true }, { policy: 'unrelated' }]) {
    const f = fixture(t, options);
    await assert.rejects(repairCommentChecker(f.ctx, f.cache, { official: true, execute: f.execute }), /npm policy|configured npm allow-scripts/);
    assert.equal(f.calls.some((args) => args.includes('postinstall')), false);
    assert.equal(fs.existsSync(path.join(f.component, 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(f.ctx.home, '.codex', 'node_modules', name)), false);
  }
});

test('repair can use bundled executable bytes under a script deny and rolls back on probe failure', async (t) => {
  const bundled = fixture(t, { deny: true, bundles: true });
  assert.equal(await repairCommentChecker(bundled.ctx, bundled.cache, { official: true, execute: bundled.execute }), true);
  assert.equal(bundled.calls.some((args) => args.includes('postinstall')), false);
  const broken = fixture(t, { bundles: true, probeFails: true });
  await assert.rejects(repairCommentChecker(broken.ctx, broken.cache, { official: true, execute: broken.execute }), /failed its consumer probe/);
  assert.match(commentChecker(broken.ctx, broken.cache).issue, /cannot resolve/);
});

test('repair refuses an unofficial source or missing lock integrity before npm runs', async (t) => {
  const f = fixture(t);
  await assert.rejects(repairCommentChecker(f.ctx, f.cache, { official: false, execute: f.execute }), /official/);
  fs.writeFileSync(path.join(f.cache, 'package-lock.json'), '{}');
  await assert.rejects(repairCommentChecker(f.ctx, f.cache, { official: true, execute: f.execute }), /SHA-512 integrity/);
  assert.deepEqual(f.calls, []);
});
