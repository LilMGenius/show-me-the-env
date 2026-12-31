// Which hook commands are broken and how a wrapper is named: pure decisions, and the plugin that never patches itself.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { assert, assertContains, read, test } from '../harness.mjs';
import { isIncompatible, MAP_FILE, orphanHookFiles, trailingArgs, hookName } from '../../../src/hooks/rules.mjs';

const claude = { rootVar: 'CLAUDE_PLUGIN_ROOT', isInstalled: () => false };
const R = '${CLAUDE_PLUGIN_ROOT}';

test('CASE-07: a .sh target is incompatible, a .cmd command is not', () => {
  assert(isIncompatible('bash ' + R + '/hooks/check.sh', claude), '.sh should be flagged');
  assert(!isIncompatible('"' + R + '/_hooks/run-hook.cmd" check', claude), 'already-patched should be skipped');
  assert(!isIncompatible('node ' + R + '/hooks/check.js', claude), 'node resolves under both dispatchers');
});

test('CASE-08: a bare command is flagged only when it is not installed', () => {
  assert(isIncompatible('wh-nonexistent --check', claude), 'missing binary should be flagged');
  assert(!isIncompatible('wh-nonexistent --check', { ...claude, isInstalled: () => true }), 'installed binary is fine');
});

test('CASE-09: bare python3 is always wrapped, even with a path argument', () => {
  assert(isIncompatible('python3 ' + R + '/hooks/x.py', claude), 'bare python3 should be flagged');
});

test('CASE-10: only the arguments after the script path are preserved', () => {
  assert(trailingArgs('bash ' + R + '/hooks/check.sh --strict -v', 'CLAUDE_PLUGIN_ROOT') === '--strict -v',
    'the script path itself must not come back as an argument');
  assert(trailingArgs('bash ' + R + '/hooks/check.sh', 'CLAUDE_PLUGIN_ROOT') === '', 'no arguments means none');
});

test('hook names are extensionless and derived from the target', () => {
  assert(hookName('bash ' + R + '/hooks/my_hook.sh', 'CLAUDE_PLUGIN_ROOT') === 'my-hook', 'underscore -> dash, no extension');
  assert(hookName('tool mcp -k inject-defaults', 'CLAUDE_PLUGIN_ROOT') === 'inject-defaults', 'keyed invocation names itself');
});

test('CASE-34: a wrapper the map shadows is a leftover, one it does not is a bridge', () => {
  const files = ['run-hook.cmd', 'run.mjs', MAP_FILE, 'session-start', 'not-yet-an-entry', 'bash-CLAUDEPLUGINROOThooksxsh'];
  const orphans = orphanHookFiles(files, { 'session-start': { target: 'hooks/session-start.sh' } },
    ['session-start', 'not-yet-an-entry']);
  assert(!orphans.includes('not-yet-an-entry'),
    'a dispatched name the map does not define is the only way that hook runs: ' + orphans.join(', '));
  assert(orphans.join(',') === 'session-start,bash-CLAUDEPLUGINROOThooksxsh',
    'the shadowed wrapper and the undispatched name are what nothing can reach: ' + orphans.join(', '));
});

// Hook repair ships inside agenv@show-me-the-env, and shipped as show-me-the-env@show-me-the-env
// before that. Under either name, as under the earliest one, it never patches itself: its own hooks already
// dispatch through run-hook.cmd, and a rewrite would replace the dispatcher it runs from. Another
// plugin beside it is still repaired, so the name does not switch the repair off.
for (const [host, name] of [['claude', 'agenv'], ['codex', 'agenv'], ['claude', 'show-me-the-env'], ['codex', 'show-me-the-env']]) {
  test('the plugin never patches itself under its ' + name + ' name on ' + host, (sb) => {
    const own = sb.install('shScript', name, host);
    const other = sb.install('shScript', 'beside-' + name, host);
    const before = read(join(own, 'hooks/hooks.json'));
    sb.run('heal', host);
    assert(read(join(own, 'hooks/hooks.json')) === before, 'its own hooks.json must be left as shipped');
    assert(!existsSync(join(own, host === 'codex' ? '_codex_hooks' : '_hooks')), 'no dispatcher copy may be written into itself');
    assertContains(join(other, 'hooks/hooks.json'), host === 'codex' ? '_codex_hooks' : '_hooks/run-hook.cmd');
  });
}
