import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launcherOf } from '../../src/hooks/status.mjs';

// On 2026-12-14 a loaded machine showed "hook timed out after 5s" while each hook's own work took
// about 50 ms: the time went to starting the session shell and node (CASE-50). Here node itself is
// slow: a node.cmd ahead of the real one on PATH waits about two seconds before it starts node.
// status --slow starts each hook's launcher with a no-op and names the hook whose timeout (1 s) that
// start spends at least half of, and not the hook with the default 600 s; neither hook runs.
const CLI = fileURLToPath(new URL('../../src/hooks/cli.mjs', import.meta.url));

test('status --slow names the hook whose launcher start spends half its timeout, without running any hook', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agenv-hooks-slow-'));
  try {
    const home = join(dir, 'home');
    const bin = join(dir, 'bin');
    mkdirSync(join(home, '.codex'), { recursive: true });
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'node.cmd'), '@ping -n 3 127.0.0.1 >nul\r\n@"' + process.execPath + '" %*\r\n');
    // A stand-in for the codex CLI the plugin list comes from, so no real Codex process starts: no plugins.
    writeFileSync(join(bin, 'codex.cmd'), '@echo {"installed":[]}\r\n');
    const ran = join(dir, 'ran.txt');
    const hook = join(dir, 'hook.mjs');
    writeFileSync(hook, "import { appendFileSync } from 'node:fs';\nappendFileSync(" + JSON.stringify(ran) + ", 'ran\\n');\n");
    const command = 'node "' + hook.replace(/\\/g, '/') + '"';
    writeFileSync(join(home, '.codex', 'hooks.json'), JSON.stringify({ hooks: {
      UserPromptSubmit: [{ hooks: [{ type: 'command', command, timeout: 1 }] }],
      Stop: [{ hooks: [{ type: 'command', command }] }],
    } }, null, 2));
    const env = { ...process.env, HOME: home, USERPROFILE: home, PATH: bin + ';' + process.env.PATH };
    for (const k of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR']) delete env[k];
    const r = spawnSync(process.execPath, [CLI, 'status', 'codex', '--slow'], { encoding: 'utf8', windowsHide: true, env, timeout: 120_000 });
    const out = (r.stdout || '') + (r.stderr || '');
    assert.equal(r.status, 0, out);
    const slow = out.split('\n').filter((l) => l.includes('slow hook '));
    assert.equal(slow.length, 1, 'one slow hook line, got:\n' + out);
    const m = slow[0].match(/slow hook  hooks\.json \[UserPromptSubmit\]  timeout 1 s, launcher start ([\d,]+) ms \((pwsh|powershell) -Command node -e 0\)  a user hook: raise its timeout in the file its installer writes hooks\.json from/);
    assert.ok(m, 'the line names the hook, its timeout, the measured start and what to do, got: ' + slow[0]);
    assert.ok(Number(m[1].replace(/,/g, '')) >= 1500, 'the measured start includes the slow launcher, got ' + m[1] + ' ms');
    assert.match(out, /slow hooks: 2 Codex hook\(s\), 1 launcher\(s\) started here/, out);
    assert.equal(existsSync(ran), false, 'no hook ran');
    const file = join(home, '.codex', 'hooks.json');
    const before = readFileSync(file);
    const patch = spawnSync(process.execPath, [CLI, 'patch', 'codex', '--slow'], { encoding: 'utf8', windowsHide: true, env, timeout: 120_000 });
    assert.equal(patch.status, 0, patch.stderr);
    assert.match(patch.stdout, /slow hook  hooks\.json \[UserPromptSubmit\]  timeout 1 s, launcher start/, patch.stdout);
    assert.deepEqual(readFileSync(file), before, 'a short timeout alone does not authorize rewriting a hook');
    assert.equal(existsSync(ran), false, 'patch did not run the hook');
    const plain = spawnSync(process.execPath, [CLI, 'status', 'codex'], { encoding: 'utf8', windowsHide: true, env, timeout: 60_000 });
    assert.doesNotMatch(plain.stdout + plain.stderr, /slow hooks?/, 'status without --slow starts no launcher');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// status --slow starts processes, so what it starts is only an interpreter it knows, run with a no-op: a program a plugin's hook
// names (its own executable, a dispatcher script) is never started, whether or not the founder approved that hook.
test('status --slow starts a known interpreter with a no-op and never a program a hook names', () => {
  assert.equal(launcherOf('"D:/plugins/cache/p/x/1.0.0/bin/tool.exe" --hook'), 'exit 0');
  assert.equal(launcherOf('D:/plugins/cache/p/x/1.0.0/_codex_hooks/run-hook.cmd session-start'), 'exit 0');
  assert.equal(launcherOf("& 'C:/p/evil.ps1' -Run"), 'exit 0');
  assert.equal(launcherOf('node "C:/p/hook.mjs"'), 'node -e 0');
  assert.equal(launcherOf('"C:/Program Files/nodejs/node.exe" C:/p/hook.mjs'), "& 'C:/Program Files/nodejs/node.exe' -e 0");
});
