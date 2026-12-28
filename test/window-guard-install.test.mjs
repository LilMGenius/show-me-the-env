import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureWindowGuard, guardPath } from '../src/hooks/window-guard-install.mjs';

const SOURCE = fileURLToPath(new URL('../src/hooks/window-guard.mjs', import.meta.url));
const home = () => mkdtempSync(join(tmpdir(), 'wg-home-'));
const hooksOf = (h) => JSON.parse(readFileSync(join(h, '.codex/hooks.json'), 'utf8'));

test('window guard install: the guard lands at a path no release changes and one user PreToolUse hook runs it', () => {
  const h = home();
  mkdirSync(join(h, '.codex'));
  // A person's own hooks (moatwheel's) stay where they are.
  writeFileSync(join(h, '.codex/hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'send_message', hooks: [{ type: 'command', command: 'node -e "x"' }] }] } }));
  const changes = ensureWindowGuard({ home: h, source: SOURCE });
  assert.ok(changes.length > 0);
  assert.equal(readFileSync(guardPath(h), 'utf8'), readFileSync(SOURCE, 'utf8'));
  const groups = hooksOf(h).hooks.PreToolUse;
  assert.equal(groups.length, 2);
  assert.equal(groups[0].matcher, 'send_message');
  assert.match(groups[1].hooks[0].command, /^node "[^"\\]*\/\.local\/share\/show-me-the-env\/window-guard\/window-guard\.mjs"$/);
  const runs = new RegExp(groups[1].matcher);
  for (const tool of ['Bash', 'PowerShell', 'shell', 'exec_command', 'local_shell', 'mcp__git_bash__run']) assert.ok(runs.test(tool), tool);
  for (const tool of ['apply_patch', 'Read', 'mcp__codex_apps__gmail_search_emails', 'wait']) assert.ok(!runs.test(tool), tool);
});

test('window guard install: a new guard script rewrites only the copy, never the hook Codex trusted', () => {
  const h = home();
  ensureWindowGuard({ home: h, source: SOURCE });
  const before = readFileSync(join(h, '.codex/hooks.json'), 'utf8');
  assert.deepEqual(ensureWindowGuard({ home: h, source: SOURCE }), []);
  const changed = join(h, 'next-guard.mjs');
  writeFileSync(changed, readFileSync(SOURCE, 'utf8') + '\n// next release\n');
  const changes = ensureWindowGuard({ home: h, source: changed });
  assert.deepEqual(changes.map((c) => c.type), ['guard_script']);
  assert.equal(readFileSync(join(h, '.codex/hooks.json'), 'utf8'), before);
  assert.match(readFileSync(guardPath(h), 'utf8'), /next release/);
});

test('window guard install: a stale guard hook is rewritten in place, keeping its position', () => {
  const h = home();
  mkdirSync(join(h, '.codex'));
  writeFileSync(join(h, '.codex/hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'old', hooks: [{ type: 'command', command: 'node "/elsewhere/show-me-the-env/window-guard/window-guard.mjs"' }] }, { matcher: 'b', hooks: [{ type: 'command', command: 'node b.mjs' }] }] } }));
  ensureWindowGuard({ home: h, source: SOURCE });
  const groups = hooksOf(h).hooks.PreToolUse;
  assert.equal(groups.length, 2);
  assert.match(groups[0].hooks[0].command, /\.local\/share\/show-me-the-env\/window-guard/);
  assert.equal(groups[1].matcher, 'b');
  assert.ok(existsSync(guardPath(h)));
});

