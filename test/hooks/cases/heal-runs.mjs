// When a repair runs, how long it may take, what it says and what it never touches.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assert, assertContains, hookMap, read, REPO, test } from '../harness.mjs';
import { eachHook } from '../../../src/hooks/hosts.mjs';
import { statusOf } from '../staging.mjs';

test('CASE-11: every heal records its own install path for the slash commands', (sb) => {
  sb.install('shScript', 'case11');
  sb.run('heal', 'claude');
  assertContains(sb.state('root'), REPO);
});

test('CASE-25: every heal leaves a heartbeat line on disk', (sb) => {
  sb.install('shScript', 'case25');
  const { out } = sb.run('heal', 'claude');
  const log = read(sb.state('last-run.log')).trim().split('\n');
  assert(log.length === 1, 'expected exactly one heartbeat, got: ' + log.length);
  for (const field of ['dur=', 'plugins=', 'patched=', 'settings=', 'fixed=', 'issues=']) {
    assert(log[0].includes(field), 'heartbeat is missing ' + field + ': ' + log[0]);
  }
  assert(!out.includes('dur='), 'the heartbeat belongs on disk, not in the output');
});

test('--changed-only skips when no plugin hooks changed', (sb) => {
  sb.install('shScript', 'guard');
  sb.run('heal', 'claude');
  const { out } = sb.run('heal', 'claude', '--changed-only');
  assert(out.trim() === '', 'the hot path should be silent, got: ' + out);
});

test('CASE-26: the hot path enumerates nothing when nothing changed', (sb) => {
  sb.install('shScript', 'cost', 'codex');
  sb.run('heal', 'codex');
  const before = sb.codexCalls();
  assert(before > 0, 'the full run should have enumerated at least once');
  sb.run('heal', 'codex', '--changed-only');
  assert(sb.codexCalls() === before, 'the guard must not shell out to enumerate plugins');
});

test('CASE-26: the hot path still heals a newly installed plugin', (sb) => {
  sb.install('shScript', 'first');
  sb.run('heal', 'claude');
  const plugin = sb.install('entryMissing', 'second');
  sb.run('heal', 'claude', '--changed-only');
  assert(hookMap(plugin)['my-hook'], 'a plugin installed after the stamp should still be healed');
});

// A Codex config write (a /hooks trust, a marketplace refresh) sends the next
// prompt's guard to a full heal, whose `codex plugin list` can hang on its
// remote catalogue request; the host kills a hook at 20 s whatever it waits on.
const codexStateFile = (sb, name) => join(sb.home, '.codex/agenv-hooks', name);
const touchCodexConfig = (sb) => {
  mkdirSync(join(sb.home, '.codex'), { recursive: true });
  writeFileSync(join(sb.home, '.codex/config.toml'), '# changed ' + Date.now() + '\n');
};

test('CASE-44: the per-prompt guard returns within its budget while codex plugin list stalls, and the heal still ends', (sb) => {
  sb.install('shScript', 'case44', 'codex');
  sb.run('heal', 'codex');
  touchCodexConfig(sb);
  sb.stallCodex(8000);
  const r = sb.prompt('heal', 'codex', '--changed-only');
  assert(r.status === 0, 'the guard should exit 0, got ' + r.status + ': ' + r.stderr);
  assert(r.ms < 4000, 'the guard should return long before the stalled listing ends, took ' + r.ms + ' ms');
  sb.settle();
  const last = read(codexStateFile(sb, 'last-run.log')).trim().split('\n').pop();
  assert(/plugins=1\b/.test(last), 'the heal left running should finish its scan and log it, got: ' + last);
});

test('CASE-44: a failed codex plugin list leaves the watch list as it was', (sb) => {
  sb.install('shScript', 'case44list', 'codex');
  sb.run('heal', 'codex');
  const seen = read(codexStateFile(sb, 'seen.json'));
  assert(seen.includes('case44list'), 'the full heal should watch the plugin hooks file, got: ' + seen);
  sb.breakCodex();
  touchCodexConfig(sb);
  sb.run('heal', 'codex', '--changed-only');
  assert(read(codexStateFile(sb, 'seen.json')) === seen, 'an unread plugin list must not shrink the watch list to the registry');
});

test('CASE-44: a run that could not read the codex plugin list never reports healthy', (sb) => {
  sb.install('shScript', 'case44report', 'codex');
  sb.run('heal', 'codex');
  sb.breakCodex();
  const status = statusOf(sb, 'codex');
  assert(!status.includes('healthy'), 'status must not call an unread plugin list healthy, got:\n' + status);
  assert(/unread list/.test(status), 'status should name the unread plugin list, got:\n' + status);
  const announced = sb.run('heal', 'codex', '--announce').stdout;
  assert(!/0 issue\(s\) open/.test(announced), 'the session-start line must not report no open issue, got:\n' + announced);
  assert(/plugin list unread/.test(announced), 'the session-start line should say the list was unread, got:\n' + announced);
});

// A hook whose happy path is silent is indistinguishable from a hook the host
// never dispatched, and the run log cannot tell them apart either: a manual
// repair writes the same line. So one surface says so out loud - stdout at
// session start, which both hosts inject into the session as it stands - and
// every other surface stays silent, because a UserPromptSubmit hook's stdout
// lands in the model's context on every prompt.
test('CASE-32: session start announces the run, and nothing else writes to stdout', (sb) => {
  sb.install('shScript', 'case32');

  const quiet = sb.run('heal', 'claude');
  assert(quiet.stdout.trim() === '', 'a plain heal must leave stdout empty, got: ' + quiet.stdout);

  const loud = sb.run('heal', 'claude', '--announce');
  assert(/^agenv hooks: /m.test(loud.stdout), 'an announced heal must report the run: ' + loud.stdout);
  assert(loud.stdout.includes('hook file(s)'), 'and say what was scanned: ' + loud.stdout);

  // Healing every host in one invocation announces each of them, so a session
  // that repaired two hosts cannot read as though it repaired one.
  const both = sb.run('heal', '--announce');
  assert(both.stdout.split('\n').filter((l) => l.includes('hook file(s)')).length === 2,
    'every host must announce its own run: ' + both.stdout);

  // The shipped manifests are what actually decide this, per host and event.
  for (const name of ['hook-dispatch/hooks.json', 'hook-dispatch/codex-hooks.json']) {
    const data = JSON.parse(read(join(REPO, name)));
    for (const { event, hook } of eachHook(data)) {
      const announced = (hook.command + ' ' + (hook.commandWindows || '')).includes('--announce');
      assert(announced === (event === 'SessionStart'),
        name + ' ' + event + ' should ' + (event === 'SessionStart' ? '' : 'not ') + 'announce');
    }
  }
});

// Codex skips an untrusted hook in silence, so the tempting repair is to write the trust hash back. A tool that can trust itself is a
// supply-chain hole, and a sentence in docs/hook-cases/plugin-discovery-and-hosts.md does not survive the next session that meets the
// symptom. So every verb runs here on a Codex home with a hook nobody approved and one whose approval lapsed, and Codex's file must
// come out as it went in. What the dispatcher asks Codex itself to write is held in test/hooks/dispatch-switch.test.mjs.
test('CASE-33: no verb of hook repair changes what Codex records about trust', (sb) => {
  const plugin = sb.install('shScript', 'case33', 'codex');
  const toml = join(sb.home, '.codex/config.toml');
  mkdirSync(dirname(toml), { recursive: true });
  const body = ['[plugins."case33@test"]', 'enabled = true', '', '[hooks.state."case33@test:hooks/hooks.json:pre_tool_use:0:0"]', 'trusted_hash = "sha256:lapsed"', 'enabled = false', '',
    '[hooks.state."case33@test:hooks/hooks.json:stop:0:0"]', 'enabled = true', ''].join('\n');
  writeFileSync(toml, body);
  for (const verb of [['status'], ['heal'], ['heal', '--changed-only'], ['heal', '--announce'], ['patch']]) {
    sb.run(verb[0], 'codex', ...verb.slice(1));
    sb.settle();
    assert(read(toml) === body, verb.join(' ') + ' changed config.toml:\n' + read(toml));
  }
  assertContains(join(plugin, 'hooks/hooks.json'), '_codex_hooks');
});

// How many times the engine has run a repair: every heal appends one line.
const healRuns = (sb) => {
  try {
    return read(sb.state('last-run.log')).split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
};

test('CASE-30: patch repairs a broken plugin and reports healthy in one run', (sb) => {
  const plugin = sb.install('shScript', 'case30broken');
  const { out } = sb.run('patch', 'claude');
  assert(out.includes('incompatible'), 'the report must show what was wrong first: ' + out);
  assert(out.includes('healthy'), 'and prove it is fixed afterwards: ' + out);
  assertContains(join(plugin, 'hooks/hooks.json'), '_hooks/run-hook.cmd');
});

test('CASE-30: patch on a healthy host reports without repairing', (sb) => {
  sb.install('shScript', 'case30healthy');
  sb.run('heal', 'claude');
  const before = healRuns(sb);
  const { out } = sb.run('patch', 'claude');
  assert(out.includes('healthy'), 'a healthy host still gets a report: ' + out);
  assert(healRuns(sb) === before, 'a healthy host must not be repaired again: ' + before + ' -> ' + healRuns(sb));
});

// A repair someone ran by hand left the report of an earlier one in place, so it read as the result of this one.
test('CASE-53: a heal run by hand tries the dispatcher again and replaces the last report', (sb) => {
  sb.install('shScript', 'case53', 'codex');
  sb.run('heal', 'codex');
  const reportFile = codexStateFile(sb, 'last-heal.txt');
  writeFileSync(codexStateFile(sb, 'dispatch.json'), JSON.stringify({ switchedOff: [] }));
  writeFileSync(reportFile, 'agenv hooks: open /hooks in Codex and approve the 4 hooks\n');
  const started = Date.now();
  // The stand-in codex has no app server, so what this run says about the dispatcher is that it could not ask.
  const { stderr } = sb.run('heal', 'codex');
  assert(stderr.includes('Codex settings were left as they were'), 'the heal should have asked Codex, got: ' + stderr);
  const report = read(reportFile);
  assert(!report.includes('approve the 4 hooks'), 'the earlier report should be gone, got: ' + report);
  assert(report.includes('Codex settings were left as they were'), 'the report should hold what this run said, got: ' + report);
  assert(Date.parse(report.match(/report of (\S+)/)?.[1]) >= started, 'the report should carry its own time, got: ' + report);
});
