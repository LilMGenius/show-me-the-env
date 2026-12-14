import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// After omo moved to 5.1.111 on 2026-12-14, a Codex process started without
// --dangerously-bypass-hook-trust refused its hooks with "plugin contents changed; hook approval
// required": the approvals in config.toml held the earlier bundle's digest (CASE-51). A heal that
// sees a plugin's installed version change carries each approval whose trusted_hash still equals the
// hook's declaration to the new bundle, and leaves a never-approved hook and a changed one alone.
const REPO = fileURLToPath(new URL('../..', import.meta.url));
const CLI = join(REPO, 'src/hooks/cli.mjs');
const MEASURE = join(REPO, 'scripts/measure-codex-hook-bundle.mjs');
const sha = (text) => 'sha256:' + createHash('sha256').update(text).digest('hex');

// Each declaration hash is written out as the compact, key-sorted JSON Codex hashes (hook_hash and
// version_for_toml at rust-v0.177.4): the Windows command, unexpanded, as command; the timeout set or
// Codex's default; async false; a matcher only for events that keep one.
const HOOKS = {
  SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: 'node x', commandWindows: 'node "${PLUGIN_ROOT}/hooks/start.mjs"', timeout: 5 }] }],
  UserPromptSubmit: [{ matcher: 'ignored', hooks: [{ type: 'command', command: 'node y', commandWindows: 'node "${PLUGIN_ROOT}/hooks/prompt.mjs"', timeout: 5 }] }],
  Stop: [{ hooks: [{ type: 'command', command: 'node z', commandWindows: 'node "${PLUGIN_ROOT}/hooks/stop.mjs"', statusMessage: 'saving' }] }],
};
const START = sha('{"event_name":"session_start","hooks":[{"async":false,"command":"node \\"${PLUGIN_ROOT}/hooks/start.mjs\\"","timeout":5,"type":"command"}],"matcher":"startup"}');
const STOP = sha('{"event_name":"stop","hooks":[{"async":false,"command":"node \\"${PLUGIN_ROOT}/hooks/stop.mjs\\"","statusMessage":"saving","timeout":600,"type":"command"}]}');

function bundle(root, version, startBody) {
  mkdirSync(join(root, '.codex-plugin'), { recursive: true });
  mkdirSync(join(root, 'hooks'), { recursive: true });
  writeFileSync(join(root, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'demo', version, hooks: './hooks/hooks.json' }));
  writeFileSync(join(root, 'hooks', 'hooks.json'), JSON.stringify({ hooks: HOOKS }, null, 2));
  for (const name of ['prompt', 'stop']) writeFileSync(join(root, 'hooks', name + '.mjs'), '// ' + name + '\n');
  writeFileSync(join(root, 'hooks', 'start.mjs'), startBody);
}

const measure = (root) => JSON.parse(spawnSync(process.execPath, [MEASURE, root], { encoding: 'utf8' }).stdout).contentHash;

test('the declaration hash is written as Codex writes it', async () => {
  const { declarationHash, versionHash } = await import('../../src/hooks/trust.mjs');
  // codex-rs/config/src/fingerprint_tests.rs: one value, keys in either order, one digest.
  assert.equal(versionHash({ rows: [{ z: 2, a: 1 }, { z: 4, a: 3 }], nested: { z: 'text', a: true } }),
    'sha256:a5e4c8fbdbc75d185b0f2b5291bfb2de10e8c523d6c89248876fd78a97c83176');
  assert.equal(declarationHash('SessionStart', HOOKS.SessionStart[0], HOOKS.SessionStart[0].hooks[0]), START);
  assert.equal(declarationHash('Stop', HOOKS.Stop[0], HOOKS.Stop[0].hooks[0]), STOP);
});

test('a heal after a plugin update carries an unchanged approved hook to the new bundle and leaves the others', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agenv-hook-trust-'));
  try {
    const home = join(dir, 'home');
    const bin = join(dir, 'bin');
    const cache = join(home, '.codex', 'plugins', 'cache', 'test', 'demo');
    mkdirSync(bin, { recursive: true });
    const v1 = join(cache, '1.0.0');
    bundle(v1, '1.0.0', '// start 1\n');
    // A stand-in for the codex CLI, so no real Codex process starts: it lists the plugin from plugins.json.
    const listed = join(dir, 'plugins.json');
    const list = (path) => writeFileSync(listed, JSON.stringify({ installed: [{ pluginId: 'demo@test', name: 'demo', installed: true, enabled: true, source: { path } }] }));
    writeFileSync(join(dir, 'codex.mjs'), "import { readFileSync } from 'node:fs';\nprocess.stdout.write(readFileSync(" + JSON.stringify(listed) + ", 'utf8'));\n");
    writeFileSync(join(bin, 'codex.cmd'), '@"' + process.execPath + '" "' + join(dir, 'codex.mjs') + '" %*\r\n');
    list(v1);
    const env = { ...process.env, HOME: home, USERPROFILE: home, PATH: bin + ';' + process.env.PATH };
    for (const k of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR']) delete env[k];
    const heal = () => {
      const r = spawnSync(process.execPath, [CLI, 'heal', 'codex'], { encoding: 'utf8', windowsHide: true, env, timeout: 120_000 });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      return r.stdout + r.stderr;
    };
    heal();

    const old = measure(v1);
    const state = (key, lines) => '[hooks.state."demo@test:hooks/hooks.json:' + key + '"]\r\n' + lines.join('\r\n') + '\r\n';
    const approved = state('session_start:0:0', ['enabled = true', 'trusted_hash = "' + START + '"', 'trusted_content_hash = "' + old + '"']);
    const config = 'model = "example"\r\n\r\n' + approved + '\r\n'
      + state('user_prompt_submit:0:0', ['enabled = true']) + '\r\n'
      + state('stop:0:0', ['trusted_hash = "' + sha('an earlier declaration') + '"', 'trusted_content_hash = "' + old + '"']);
    const toml = join(home, '.codex', 'config.toml');
    writeFileSync(toml, config);

    const v2 = join(cache, '1.1.0');
    cpSync(v1, v2, { recursive: true });
    writeFileSync(join(v2, 'hooks', 'start.mjs'), '// start 2\n');
    writeFileSync(join(v2, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'demo', version: '1.1.0', hooks: './hooks/hooks.json' }));
    list(v2);
    const fresh = measure(v2);
    assert.notEqual(fresh, old);
    const out = heal();

    assert.equal(readFileSync(toml, 'utf8'), config.replace(approved, approved.replace(old, fresh)),
      'only the approved hook\'s trusted_content_hash changes, to the new bundle; heal said:\n' + out);
    const written = statSync(toml).mtimeMs;
    heal();
    assert.equal(statSync(toml).mtimeMs, written, 'a heal with nothing to carry leaves config.toml unwritten');
    assert.match(readFileSync(join(home, '.codex', 'agenv-hooks', 'hook-trust.log'), 'utf8'), /carried the \/hooks approval of demo@test:hooks\/hooks\.json:session_start:0:0 to .*1\.1\.0/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
