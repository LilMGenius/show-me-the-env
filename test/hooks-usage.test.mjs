// agenv hooks with no words, --help or -h prints the hooks usage and exits 0. It never starts the hook
// repair CLI (src/hooks/cli.mjs), whose verb without one is heal, a repair that rewrites hook settings. The
// home is a scratch folder, and every node process the run starts loads a preload that records a start of
// the repair CLI and stops it before any of its code runs, so no form of this test repairs anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { run } from '../src/runtime.mjs';

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'agenv.mjs');
// A user hook command the repair rewrites on Windows: a backslash path (CASE-20) and a bare interpreter (CASE-23).
const SETTINGS = '{\n  "hooks": {\n    "SessionStart": [{ "hooks": [{ "type": "command", "command": "python3 C:\\\\fixture\\\\hooks\\\\start.py" }] }]\n  }\n}\n';

test('agenv hooks with no words, --help or -h prints its verbs and exits 0 without starting the repair CLI', async (t) => {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'agenv-hooks-usage-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const files = [path.join(home, '.claude', 'settings.json'), path.join(home, '.codex', 'hooks.json')];
  for (const f of files) { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, SETTINGS); }
  const started = path.join(root, 'started.jsonl');
  const preload = path.join(root, 'preload.mjs');
  writeFileSync(preload, "import { appendFileSync } from 'node:fs';\nif (/[\\\\/]src[\\\\/]hooks[\\\\/]cli\\.mjs$/.test(process.argv[1] ?? '')) { appendFileSync(" + JSON.stringify(started) + ", JSON.stringify(process.argv.slice(2)) + '\\n'); process.exit(97); }\n");
  const env = { ...process.env, HOME: home, USERPROFILE: home, NODE_OPTIONS: '--import="' + pathToFileURL(preload).href + '"' };
  for (const k of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'AGENV_DATA_ROOT']) delete env[k];
  const agenv = async (...args) => {
    const r = await run({ executable: process.execPath, args: [bin, 'hooks', ...args], env, timeoutMs: 60_000 });
    return { exit: r.exit, out: r.stdout.text, err: r.stderr.text };
  };
  for (const args of [[], ['--help'], ['-h']]) {
    const r = await agenv(...args);
    const what = 'agenv hooks ' + args.join(' ');
    assert.equal(r.exit, 0, what + ': ' + r.out + r.err);
    for (const verb of ['status', 'patch', 'heal', 'watch', 'install-watch']) assert.match(r.out, new RegExp('^  ' + verb + ' ', 'm'), what + ' names ' + verb + ': ' + r.out);
    assert.equal(existsSync(started), false, what + ' started the repair CLI: ' + (existsSync(started) ? readFileSync(started, 'utf8') : ''));
  }
  for (const f of files) assert.equal(readFileSync(f, 'utf8'), SETTINGS, f + ' kept its bytes');
  // A verb still reaches the CLI, which the preload stops and records: the check above sees a start.
  const status = await agenv('status', 'nosuchhost');
  assert.equal(status.exit, 97, status.out + status.err);
  assert.deepEqual(readFileSync(started, 'utf8').trim().split('\n').map((l) => JSON.parse(l)), [['status', 'nosuchhost']]);
});

