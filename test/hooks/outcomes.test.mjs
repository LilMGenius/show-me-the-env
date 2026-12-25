import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { codexDrift, watchCodex } from '../../src/hooks/codex-upkeep.mjs';
import { movedNotify, repairAppPaths } from '../../src/hooks/notify.mjs';
import { outcomeLines, readOutcomes } from '../../src/hooks/outcomes.mjs';

const NOW = Date.parse('2026-12-25T03:00:00Z');
async function home(t, rows) {
  const codexHome = mkdtempSync(join(tmpdir(), 'agenv-outcomes-'));
  t.after(() => rmSync(codexHome, { recursive: true, force: true, maxRetries: 5 }));
  if (!rows) return codexHome;
  const { DatabaseSync } = await import('node:sqlite');
  writeFileSync(join(codexHome, 'logs_1.sqlite'), '');
  const db = new DatabaseSync(join(codexHome, 'logs_2.sqlite'));
  db.exec('create table logs (id integer primary key, ts integer, target text, feedback_log_body text)');
  for (const [hoursAgo, target, body] of rows) db.prepare('insert into logs (ts, target, feedback_log_body) values (?, ?, ?)').run(Math.round(NOW / 1000 - hoursAgo * 3600), target, body);
  db.close();
  return codexHome;
}
const timing = (event, plugin, ms, limit, failed, more = '') => 'hook_timing thread_id=x event="' + event + '" source="plugin" plugin="' + plugin + '" ms=' + ms + ' timeout_sec=' + limit + ' status=' + (failed ? 'Failed' : 'Completed') + ' failed=' + failed + more;

test('hooks that timed out or failed in the last day are counted by plugin and event, and slow ones are not failures', async (t) => {
  const codexHome = await home(t, [
    [1, 'codex_hook_timing', timing('PreToolUse', 'omo', 5002, 5, true)], [2, 'codex_hook_timing', timing('PreToolUse', 'omo', 5010, 5, true)],
    [3, 'codex_hook_timing', timing('PostToolUse', 'omo', 900, 30, true, ' exit_code=1')], [1, 'codex_hook_timing', timing('Stop', 'codexclaw', 6000, 15, false)],
    [30, 'codex_hook_timing', timing('Stop', 'codexclaw', 15000, 15, true)],
    [1, 'codex_core::hook_runtime', 'after_agent hook failed; continuing turn_id=a hook_name=legacy_notify error=x'],
  ]);
  const read = await readOutcomes(codexHome, NOW);
  assert.deepEqual(read.failures, [
    { hook: 'omo PreToolUse', timedOut: 2, failed: 0, last: NOW - 3600e3 }, { hook: 'omo PostToolUse', timedOut: 0, failed: 1, last: NOW - 3 * 3600e3 }, { hook: 'notify', timedOut: 0, failed: 1, last: NOW - 3600e3 },
  ]);
  assert.match(outcomeLines(read).join('\n'), /4 hook runs failed in the last 24 hours[\s\S]*omo PreToolUse[\s\S]*2 timed out/);
});

test('failures the dispatcher logged are counted beside those Codex logged', async (t) => {
  const codexHome = await home(t, []);
  mkdirSync(join(codexHome, 'agenv-hooks/dispatch-log'), { recursive: true });
  writeFileSync(join(codexHome, 'agenv-hooks/dispatch-log/2026-12-25.jsonl'), JSON.stringify({ at: new Date(NOW - 60e3).toISOString(), event: 'Stop', hooks: [{ name: 'a', outcome: 'ok' }, { name: 'b', outcome: 'timed out after 10 s' }], skipped: [] }) + '\n');
  assert.deepEqual((await readOutcomes(codexHome, NOW)).failures, [{ hook: 'b Stop', timedOut: 1, failed: 0, last: NOW - 60e3 }]);
});

test('a line a crash damaged is skipped and said, and yesterday\'s compressed log still counts', async (t) => {
  const codexHome = await home(t, []);
  const dir = join(codexHome, 'agenv-hooks/dispatch-log');
  mkdirSync(dir, { recursive: true });
  const line = (minutesAgo, name) => JSON.stringify({ at: new Date(NOW - minutesAgo * 60e3).toISOString(), event: 'Stop', hooks: [{ name, outcome: 'timed out after 10 s' }], skipped: [] }) + '\n';
  // What the bluescreen of 2026-12-25 left: zero bytes where lines were, and the next line right behind them.
  writeFileSync(join(dir, '2026-12-25.jsonl'), line(3, 'before') + '\0'.repeat(40) + line(1, 'after') + line(1, 'cut').slice(0, 30));
  writeFileSync(join(dir, '2026-12-24.jsonl.gz'), gzipSync(line(15 * 60, 'yesterday')));
  const read = await readOutcomes(codexHome, NOW);
  assert.deepEqual(read.failures.map((f) => f.hook), ['yesterday Stop', 'before Stop', 'after Stop']);
  assert.match(outcomeLines(read).join('\n'), /3 hook runs failed[\s\S]*2 damaged places/);
});

test('a log that cannot be read is said to be unread, never no failure', async (t) => {
  const read = await readOutcomes(await home(t), NOW);
  assert.equal(read.failures, null);
  assert.match(outcomeLines(read).join('\n'), /could not be read/);
});

const packaged = (version) => 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_' + version + '_x64__2p2nqsd0c76g0\\app\\tool.exe';
test('notify follows the installed app, and only when its own program is gone and the new one is there', async () => {
  const installed = ['OpenAI.Codex_26.1218.6710.0_x64__2p2nqsd0c76g0', 'OpenAI.Codex_26.1218.999.0_x64__2p2nqsd0c76g0', 'Other.App_9.0.0.0_x64__zz'];
  const there = (file) => file === packaged('26.1218.6710.0');
  assert.deepEqual(movedNotify([packaged('26.1218.5643.0'), 'turn-ended'], installed, there), [packaged('26.1218.6710.0'), 'turn-ended']);
  assert.equal(movedNotify([packaged('26.1218.6710.0'), 'turn-ended'], installed, there), null);
  assert.equal(movedNotify([packaged('26.1218.5643.0')], installed, () => false), null);
  assert.equal(movedNotify(['C:\\mine.exe'], installed, () => false), null);
  const writes = [];
  const codex = { request: async (method, params) => (method === 'config/read' ? { config: { notify: [packaged('26.1218.5643.0'), 'turn-ended'] } } : writes.push(params.edits[0])) };
  assert.match(await repairAppPaths(codex, { packages: () => installed, exists: there }), /notify/);
  assert.deepEqual(writes, [{ keyPath: 'notify', mergeStrategy: 'replace', value: [packaged('26.1218.6710.0'), 'turn-ended'] }]);
});

test('node_repl follows the installed app, its command and every path it lists, and leaves other values alone', async () => {
  const installed = ['OpenAI.Codex_26.1218.6710.0_x64__2p2nqsd0c76g0'];
  const config = { mcp_servers: { node_repl: { command: packaged('26.1218.5643.0'), env: { CODEX_HOME: 'C:\\u\\.codex', NODE_REPL_TRUSTED_CODE_PATHS: 'C:\\u\\.codex;' + packaged('26.1218.5643.0') } } } };
  const writes = [];
  const codex = { request: async (method, params) => (method === 'config/read' ? { config } : writes.push(...params.edits)) };
  await repairAppPaths(codex, { packages: () => installed, exists: (file) => file.includes('6710') || file === 'C:\\u\\.codex' });
  assert.deepEqual(writes.map((edit) => [edit.keyPath, edit.value]), [
    ['mcp_servers.node_repl.command', packaged('26.1218.6710.0')],
    ['mcp_servers.node_repl.env.NODE_REPL_TRUSTED_CODE_PATHS', 'C:\\u\\.codex;' + packaged('26.1218.6710.0')],
  ]);
});

test('the watcher sees a moved app path or a LazyCodex upgrade without its checker, and repairs one drift once', async (t) => {
  const codexHome = await home(t);
  writeFileSync(join(codexHome, 'config.toml'), "[mcp_servers.node_repl]\ncommand = '" + packaged('26.1218.5643.0') + "'\n");
  const component = join(codexHome, 'plugins/cache/sisyphuslabs/omo/5.1.192/components/comment-checker');
  mkdirSync(component, { recursive: true });
  const drift = () => codexDrift({ config: join(codexHome, 'config.toml'), cache: join(codexHome, 'plugins/cache') });
  assert.deepEqual(drift(), [packaged('26.1218.5643.0'), join(codexHome, 'plugins/cache/sisyphuslabs/omo/5.1.192/components/comment-checker')]);
  // Where the repair keeps it: outside the plugin, whose files a person approved (CASE-53).
  mkdirSync(join(codexHome, 'node_modules/@code-yeongyu/comment-checker'), { recursive: true });
  writeFileSync(join(codexHome, 'node_modules/@code-yeongyu/comment-checker/package.json'), '{}');
  writeFileSync(join(codexHome, 'config.toml'), '');
  assert.deepEqual(drift(), []);
  let repairs = 0;
  const stop = watchCodex({ every: 5, drift: () => ['moved'], repair: async () => { repairs++; return []; }, log: () => {} });
  await new Promise((done) => setTimeout(done, 40));
  stop();
  assert.equal(repairs, 1);
});

// Codex and Claude Code copy a plugin's files and install no npm package, so the session start's repair stopped at the checker and
// the count of failed runs stayed that of 16:18 on 2026-12-25 (CASE-53).
test('the checker repair loads from a plugin folder, which carries no npm packages', async (t) => {
  const plugin = await home(t);
  for (const folder of ['src', 'adapters', 'package.json']) cpSync(fileURLToPath(new URL('../../' + folder, import.meta.url)), join(plugin, folder), { recursive: true });
  const script = 'const { repairInstalledChecker } = await import(' + JSON.stringify(pathToFileURL(join(plugin, 'adapters/lazycodex/adapter.mjs')).href) + '); console.log(typeof repairInstalledChecker);';
  const loaded = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: plugin, encoding: 'utf8', windowsHide: true });
  assert.equal(loaded.stdout.trim(), 'function', loaded.stderr);
});
