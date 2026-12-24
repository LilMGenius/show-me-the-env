// CASE-51: a retired version goes with no time added, which holds only while a resumed session reads its skills from the version
// installed when it resumes. This drives the codex on PATH through it: a session opened on 1.0.0 of a plugin, the update to 1.1.0,
// the retirement of 1.0.0 by this repository's own pass, and the resume. A stand-in for the model on 127.0.0.1 records what each
// request says and a scratch CODEX_HOME holds the rest, so no account, network or real plugin is touched. Measured with codex-cli
// 0.180.0 on 2026-12-24. Run by test/hooks/run.mjs; a machine without codex skips it.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { HOSTS } from '../../src/hooks/hosts.mjs';
import { restoreStaleRoots } from '../../src/hooks/stale.mjs';

// The codex a terminal finds. An npm install on Windows puts a batch shim on PATH, and the script behind it is started directly.
function codexCommand() {
  if (process.platform !== 'win32') return spawnSync('codex', ['--version']).status === 0 ? ['codex'] : null;
  for (const file of spawnSync('where.exe', ['codex'], { encoding: 'utf8', windowsHide: true }).stdout.split(/\r?\n/).filter(Boolean)) {
    const script = join(dirname(file), 'node_modules/@openai/codex/bin/codex.js');
    if (existsSync(script)) return [process.execPath, script];
    if (/\.exe$/i.test(file)) return [file];
  }
  return null;
}
const codex = codexCommand();

// A Responses API that answers every request with one word and keeps the requests.
async function standInModel(t) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (req.method === 'POST') requests.push(body);
      const id = 'resp_' + requests.length;
      const item = { type: 'message', role: 'assistant', id: 'msg_' + requests.length, content: [{ type: 'output_text', text: 'ok' }] };
      const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [{ type: 'response.created', response: { id } }, { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id, output: [item], usage } }]) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return { requests, url: 'http://127.0.0.1:' + server.address().port + '/v1' };
}

// The versions of the plugin a request's last skill list names.
function listedVersions(request) {
  const lists = JSON.parse(request).input.map((item) => JSON.stringify(item.content ?? '')).filter((text) => /demo[\\/]+[\d.]+[\\/]+skills/.test(text));
  return [...new Set([...(lists.at(-1) ?? '').matchAll(/demo[\\/]+([\d.]+)[\\/]+skills[\\/]+look[\\/]+SKILL\.md/g)].map((m) => m[1]))];
}

test('CASE-51: a session resumed after its plugin version was retired reads its skills from the installed one', { skip: !codex && 'codex is not on PATH', timeout: 580_000 }, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agenv-resumed-')));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const [codexHome, market, work] = ['home/.codex', 'market', 'work'].map((dir) => join(root, dir));
  for (const dir of [codexHome, work, join(market, '.agents/plugins')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(market, '.agents/plugins/marketplace.json'), JSON.stringify({ name: 'mkt', plugins: [{ name: 'demo', category: 'Tools',
    source: { source: 'local', path: './plugins/demo' }, policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' } }] }));
  const publish = (version) => {
    for (const dir of ['.codex-plugin', 'skills/look']) mkdirSync(join(market, 'plugins/demo', dir), { recursive: true });
    writeFileSync(join(market, 'plugins/demo/.codex-plugin/plugin.json'), JSON.stringify({ name: 'demo', version, description: 'demo', skills: './skills/' }));
    writeFileSync(join(market, 'plugins/demo/skills/look/SKILL.md'), '---\nname: look\ndescription: looks\n---\n' + version + '\n');
  };
  const model = await standInModel(t);
  writeFileSync(join(codexHome, 'config.toml'), ['model = "stand-in"', 'model_provider = "stand-in"', '[model_providers.stand-in]', 'name = "stand-in"',
    'base_url = "' + model.url + '"', 'wire_api = "responses"', 'env_key = "STAND_IN_KEY"', ''].join('\n'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OPENAI|CODEX)_/i.test(k)));
  Object.assign(env, { CODEX_HOME: codexHome, HOME: join(root, 'home'), USERPROFILE: join(root, 'home'), STAND_IN_KEY: 'none' });
  const run = (...args) => new Promise((resolve, reject) => {
    const child = spawn(codex[0], [...codex.slice(1), ...args], { cwd: work, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { said += chunk; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(said) : reject(new Error('codex ' + args.join(' ') + ' exited ' + code + ': ' + said))));
  });
  const host = { ...HOSTS.codex, cacheDir: join(codexHome, 'plugins/cache'), stateDir: join(codexHome, 'agenv-hooks') };
  const versions = () => readdirSync(join(host.cacheDir, 'mkt/demo')).sort();
  const openedAt = Date.now();
  const running = (oldest) => ({ processes: () => ({ at: Infinity, oldest, commands: [] }) });

  publish('1.0.0');
  await run('plugin', 'marketplace', 'add', market);
  await run('plugin', 'add', 'demo@mkt');
  await run('exec', '--skip-git-repo-check', 'open');
  assert.deepEqual(listedVersions(model.requests.at(-1)), ['1.0.0']);
  restoreStaleRoots(host, running(openedAt));

  publish('1.1.0');
  await run('plugin', 'add', 'demo@mkt');
  restoreStaleRoots(host, running(openedAt));
  assert.deepEqual(versions(), ['1.0.0', '1.1.0'], 'the open session keeps its version');
  restoreStaleRoots(host, running(Infinity));
  assert.deepEqual(versions(), ['1.1.0'], 'the session has ended, so its version is retired');

  await run('exec', 'resume', '--last', '--skip-git-repo-check', 'go on');
  assert.deepEqual(listedVersions(model.requests.at(-1)), ['1.1.0'], 'the resumed session is told where its skills are now');
  assert.ok(existsSync(join(host.cacheDir, 'mkt/demo/1.1.0/skills/look/SKILL.md')), 'and the file is there to open');
});
