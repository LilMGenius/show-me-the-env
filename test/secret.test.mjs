// agenv secret: a value a person typed once reaches a program only on its standard input. Each test hands the command an invented value and
// looks for it everywhere else: the arguments and variables of every program agenv started, every file under its folders and all it said.
// Windows data protection is the real one; the macOS keychain and the Secret Service are played by an in-memory store that reads the very
// commands agenv gives them, on every system. No test opens a window: the one that does runs on a private desktop (secret-window.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { main } from '../bin/agenv.mjs';
import { load } from '../src/commands/load.mjs';
import { secret } from '../src/commands/secret.mjs';
import { seconds, splitCommandLine } from '../src/platform/keep-running.mjs';
import { commands, definition } from '../src/platform/startup.mjs';
import { planLists, readLists } from '../src/profiles/lists.mjs';
import { neverSaved } from '../src/profiles/save-policy.mjs';
import { run } from '../src/runtime.mjs';
import { wordsFor } from '../src/secret/ask.mjs';
import { NAME, secretsFolder } from '../src/secret/store.mjs';
import { gpgProgram } from '../src/signing.mjs';

const APP = path.join(import.meta.dirname, '..');
const WINDOWS = process.platform === 'win32';
const VALUE = 'Invented "pass" \\ & 100% <word> 7';
const HANGUL = 'invented 값';
const WRONG = 'Wrong-guess-42';
const PLATFORMS = ['darwin', 'linux', ...(WINDOWS ? ['win32'] : [])];
const ASKED = { caller: 'Example Agent', what: 'the sign-in of example.invalid', why: 'to publish the example page' };
const en = wordsFor('en-US');

const answer = (out, { exit = 0, err = '' } = {}) => ({ status: exit === 0 ? 'satisfied' : 'failed', exit, error: null, timedOut: false, stdout: { text: out }, stderr: { text: err } });
// The value as a program could spell it on a command line, in a variable or in a file.
const spellings = (value) => [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value), Buffer.from(value).toString('base64'), Buffer.from(value, 'utf16le').toString('base64'), Buffer.from(value).toString('hex')];
const holds = (text, value) => spellings(value).some((s) => text.includes(s));

function filesUnder(dir) {
  return existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : [];
}

// git's settings from the environment win over every file, so no test reads the signing key of whoever runs the suite.
const gitSettings = (settings) => Object.fromEntries([['GIT_CONFIG_COUNT', String(settings.length)], ...settings.flatMap(([k, v], i) => [['GIT_CONFIG_KEY_' + i, k], ['GIT_CONFIG_VALUE_' + i, v]])]);

// A machine of one platform: answers are what the person types in each window that opens, null for one they close.
function world(t, platform, { answers = [], which } = {}) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'agenv-secret-')));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const calls = [];
  const windows = [];
  const store = new Map();
  const window = (o) => {
    const text = o.args.includes('-EncodedCommand') ? Buffer.from(o.args.at(-1), 'base64').toString('utf16le') : '';
    if (text.includes('Windows.Forms')) return JSON.parse(Buffer.from(o.input, 'base64').toString('utf8'));
    if (/osascript$/.test(o.executable)) return { text: o.args.at(-4) };
    return /zenity$/.test(o.executable) ? { text: o.args.find((arg) => arg.startsWith('--text=')).slice('--text='.length) } : null;
  };
  const exec = async (o) => {
    calls.push(o);
    const said = window(o);
    if (said) {
      assert.ok(answers.length, 'a window opened that the test did not expect');
      windows.push(said);
      const typed = answers.shift();
      if (typed === null) return answer('', { exit: platform === 'win32' ? 10 : 1, err: platform === 'darwin' ? 'execution error: User canceled. (-128)' : '' });
      return answer(platform === 'win32' ? Buffer.from(typed).toString('base64') : typed + '\n');
    }
    if (o.executable === '/usr/bin/security') {
      const [service, account, value] = o.args[0] === '-i' ? o.input.match(/^add-generic-password -U -s (\S+) -a (\S+) -w (\S+)\n$/).slice(1) : [o.args[2], o.args[4]];
      if (value) store.set(service + ' ' + account, value);
      if (o.args[0] === 'find-generic-password') return store.has(service + ' ' + account) ? answer(store.get(service + ' ' + account) + '\n') : answer('', { exit: 44, err: 'The specified item could not be found in the keychain.' });
      if (o.args[0] === 'delete-generic-password') store.delete(service + ' ' + account);
      return answer('');
    }
    if (o.executable === '/usr/bin/secret-tool') {
      const id = o.args.slice(o.args.indexOf('service')).join(' ');
      if (o.args[0] === 'store') store.set(id, o.input);
      if (o.args[0] === 'clear') store.delete(id);
      return o.args[0] !== 'lookup' ? answer('') : store.has(id) ? answer(store.get(id)) : answer('', { exit: 1 });
    }
    return run(o);
  };
  const m = { platform, home: root, stateRoot: path.join(root, 'state'), env: { ...process.env, DISPLAY: ':9', GNUPGHOME: path.join(root, 'no-keys'), GIT_CONFIG_GLOBAL: path.join(root, 'no-gitconfig'), GIT_CONFIG_NOSYSTEM: '1', ...gitSettings([['commit.gpgsign', 'false']]) }, ctx: { exec, words: en, ...(platform === 'win32' ? {} : { which: which ?? (async (c) => ['/usr/bin/' + c]) }) } };
  const said = [];
  const go = async (args, values = {}, { input } = {}) => {
    const out = await secret(values, { ...m, args, ctx: { ...m.ctx, ...(input === undefined ? {} : { input: Readable.from([Buffer.from(input)]) }) } });
    said.push(JSON.stringify(out));
    return out;
  };
  // Where the value is besides a standard input, as a list a test expects empty.
  const leaks = (value) => [
    ...calls.filter((o) => holds(JSON.stringify([o.executable, ...o.args]), value) || o.args.some((a) => holds(a, value))).map((o) => 'argument of ' + o.executable),
    ...calls.filter((o) => Object.values(o.env ?? {}).some((v) => holds(String(v), value))).map((o) => 'variable of ' + o.executable),
    ...filesUnder(root).filter((f) => { const bytes = readFileSync(f); return holds(bytes.toString('utf8'), value) || holds(bytes.toString('utf16le'), value); }).map((f) => 'file ' + path.relative(root, f)),
    ...said.filter((s) => holds(s, value) || holds(s, JSON.stringify(value).slice(1, -1))).map(() => 'output'),
  ];
  return { root, m, calls, windows, store, go, leaks };
}

// A program that says what it got and where, without repeating it: whether the value it read also stands in its arguments or variables.
const READER = "let s='';process.stdin.on('data',c=>s+=c).on('end',()=>{const w=JSON.stringify(process.argv)+JSON.stringify(process.env);console.log(JSON.stringify({read:require('crypto').createHash('sha256').update(s).digest('hex'),beside:w.includes(s)||w.includes(JSON.stringify(s).slice(1,-1))}))})";
const sha = async (s) => (await import('../src/canonical.mjs')).sha256(s);

for (const platform of PLATFORMS) {
  test('a value kept from the window reaches a program on standard input and is nowhere else (' + platform + ')', { timeout: 120_000 }, async (t) => {
    const w = world(t, platform, { answers: [VALUE] });
    const kept = await w.go(['set', 'example.invalid:me@example.invalid'], ASKED);
    assert.equal(kept.exitCode, 0, kept.lines.join('\n'));
    assert.equal(kept.verified, false);
    assert.ok(kept.lines.some((l) => l.startsWith('not verified:')), 'a value agenv cannot try says so');
    const listed = await w.go(['list']);
    assert.deepEqual(listed.secrets.map((s) => Object.keys(s)), [['name', 'savedAt']]);
    assert.deepEqual(listed.lines, ['example.invalid:me@example.invalid  saved ' + kept.savedAt]);
    assert.equal((await w.go(['check', 'example.invalid:me@example.invalid'])).exitCode, 0);
    const read = await w.go(['run', 'example.invalid:me@example.invalid', process.execPath, '-e', READER]);
    assert.equal(read.exitCode, 0, read.stderr);
    assert.deepEqual(JSON.parse(read.stdout), { read: await sha(VALUE), beside: false });
    assert.deepEqual(w.leaks(VALUE), []);
    const preview = await w.go(['remove', 'example.invalid:me@example.invalid']);
    assert.equal(preview.exitCode, 3);
    assert.equal((await w.go(['list'])).secrets.length, 1, 'a preview deletes nothing');
    assert.equal((await w.go(['remove', 'example.invalid:me@example.invalid'], { approve: preview.preview.digest })).exitCode, 0);
    assert.deepEqual([(await w.go(['list'])).secrets, w.store.size, filesUnder(secretsFolder(w.m.stateRoot))], [[], 0, []]);
    assert.equal((await w.go(['run', 'example.invalid:me@example.invalid', process.execPath, '-e', READER])).exitCode, 3, 'a deleted secret asks for a person');
  });
}

test('a value on standard input loses the one line end a shell adds, and nothing else', { timeout: 120_000 }, async (t) => {
  const w = world(t, 'linux');
  for (const end of ['', '\n', '\r\n']) {
    assert.equal((await w.go(['set', 'piped'], { stdin: true }, { input: ' ' + VALUE + ' ' + end })).exitCode, 0);
    assert.equal(JSON.parse((await w.go(['run', 'piped', process.execPath, '-e', READER])).stdout).read, await sha(' ' + VALUE + ' '));
  }
  assert.equal((await w.go(['set', 'empty'], { stdin: true }, { input: '\n' })).exitCode, 5);
  assert.deepEqual(w.leaks(VALUE), []);
});

test('what a program prints comes back without the value', async (t) => {
  const w = world(t, 'linux');
  await w.go(['set', 'echoed'], { stdin: true }, { input: VALUE });
  const echo = "let s='';process.stdin.on('data',c=>s+=c).on('end',()=>{console.log('raw '+s);console.log(JSON.stringify({s}));console.error(encodeURIComponent(s)+' '+Buffer.from(s).toString('base64'));process.exit(7)})";
  const r = await w.go(['run', 'echoed', process.execPath, '-e', echo]);
  assert.equal(r.exitCode, 7, 'the exit code is the program\'s');
  assert.equal(r.stdout, 'raw [redacted:secret]\n{"s":"[redacted:secret]"}');
  assert.equal(r.stderr, '[redacted:secret] [redacted:secret]');
  assert.deepEqual(w.leaks(VALUE), []);
});

test('--input-json hands the value over inside the JSON a program reads', async (t) => {
  const w = world(t, 'linux');
  await w.go(['set', 'typed'], { stdin: true }, { input: VALUE });
  const steps = [{ action: 'fill', selector: '#user', value: 'me' }, { action: 'fill', selector: '#password', value: '{secret}' }];
  const child = "let s='';process.stdin.on('data',c=>s+=c).on('end',()=>console.log(require('crypto').createHash('sha256').update(JSON.parse(s)[1].value).digest('hex')+' '+JSON.parse(s)[0].value))";
  const r = await w.go(['run', 'typed', process.execPath, '-e', child], { 'input-json': JSON.stringify(steps) });
  assert.equal(r.stdout, (await sha(VALUE)) + ' me');
  await assert.rejects(w.go(['run', 'typed', process.execPath, '-e', child], { 'input-json': '[{"value":"x"}]' }), /holds no \{secret\}/);
  await assert.rejects(w.go(['run', 'typed', process.execPath, '-e', child], { 'input-json': 'fill' }), /is not JSON/);
  assert.deepEqual(w.leaks(VALUE), []);
});

test('a machine without its store keeps nothing and never asks', async (t) => {
  const none = world(t, 'linux', { which: async () => [] });
  const r = await none.go(['set', 'example'], ASKED);
  assert.equal(r.exitCode, 5);
  assert.match(r.lines[0], /secret-tool is not on PATH/);
  const piped = await none.go(['set', 'example'], { stdin: true }, { input: VALUE });
  assert.equal(piped.exitCode, 5);
  const silent = world(t, 'linux');
  silent.m.ctx.exec = async () => answer('', { exit: 1, err: 'secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY' });
  const dead = await silent.go(['set', 'example'], ASKED);
  assert.equal(dead.exitCode, 5);
  assert.match(dead.lines[0], /Cannot autolaunch D-Bus/);
  const refuses = world(t, 'darwin');
  refuses.m.ctx.exec = async () => answer('', { exit: 36, err: 'security: SecKeychainItemCreateFromContent: User interaction is not allowed.' });
  const locked = await refuses.go(['set', 'example'], { stdin: true }, { input: VALUE });
  assert.equal(locked.exitCode, 5);
  assert.match(locked.lines[0], /User interaction is not allowed/);
  const unknown = world(t, 'sunos');
  assert.match((await unknown.go(['set', 'example'], { stdin: true }, { input: VALUE })).lines[0], /no account-locked store on sunos/);
  for (const w of [none, silent, refuses, unknown]) assert.deepEqual([filesUnder(w.root), w.windows, w.leaks(VALUE)], [[], [], []]);
});

test('a failing store cannot echo its input into an error', async (t) => {
  for (const platform of PLATFORMS) {
    const w = world(t, platform);
    const exec = w.m.ctx.exec;
    w.m.ctx.exec = async (o) => o.input ? answer('', { exit: 1, err: 'refused ' + Buffer.from(VALUE).toString('base64') + ' ' + VALUE }) : exec(o);
    const result = await w.go(['set', 'example'], { stdin: true }, { input: VALUE });
    assert.equal(result.exitCode, 5);
    assert.deepEqual(w.leaks(VALUE), []);
  }
});

test('a store that gives back something else counts as nothing saved', async (t) => {
  const w = world(t, 'darwin');
  const real = w.m.ctx.exec;
  w.m.ctx.exec = async (o) => (o.args[0] === 'find-generic-password' ? answer('AAAA\n') : real(o));
  const r = await w.go(['set', 'example'], { stdin: true }, { input: VALUE });
  assert.equal(r.exitCode, 5);
  assert.deepEqual(filesUnder(w.root), []);
});

test('no window opens unless the request says who asks, whose password it is and why', async (t) => {
  for (const platform of PLATFORMS) {
    const w = world(t, platform, { answers: [] });
    for (const missing of ['caller', 'what', 'why']) for (const given of [undefined, '', '   ']) {
      const r = await w.go(['set', 'signing-key'], { ...ASKED, [missing]: given });
      assert.equal(r.exitCode, 2, platform + ' ' + missing);
      assert.match(r.lines[0], new RegExp('no window was opened: .*this request gives no --' + missing + '$'));
    }
    assert.equal((await w.go(['set', 'example'], { ...ASKED, why: 'one line\nand another' })).exitCode, 2);
    assert.deepEqual(w.calls, [], 'nothing was started');
  }
});

test('the window says who asks, whose password it is, why, and where it is kept, in either language', async (t) => {
  for (const platform of PLATFORMS) for (const locale of ['en-US', 'ko-KR']) {
    const words = wordsFor(locale);
    const w = world(t, platform, { answers: [null] });
    w.m.ctx.words = words;
    const r = await w.go(['set', 'example'], ASKED);
    assert.equal(r.exitCode, 3);
    assert.match(r.lines[0], /nothing was saved/);
    for (const said of [...Object.values(ASKED), words.place[platform]]) assert.ok(w.windows[0].text.includes(said), platform + ' ' + locale + ': ' + said);
    assert.deepEqual(filesUnder(w.root), []);
  }
});

test('letters an input method produces are named and asked for once more when the value cannot be tried', async (t) => {
  const w = world(t, 'linux', { answers: [HANGUL, VALUE] });
  assert.equal((await w.go(['set', 'corrected'], ASKED)).exitCode, 0);
  assert.ok(!w.windows[0].text.includes(en.ascii) && w.windows[1].text.includes(en.ascii) && w.windows[1].text.includes(en.again));
  assert.equal(JSON.parse((await w.go(['run', 'corrected', process.execPath, '-e', READER])).stdout).read, await sha(VALUE));
  const meant = world(t, 'linux', { answers: [HANGUL, HANGUL] });
  const kept = await meant.go(['set', 'meant'], ASKED);
  assert.equal(kept.exitCode, 0);
  assert.ok(kept.lines.includes('it holds characters outside ASCII'));
  const empty = world(t, 'linux', { answers: ['', VALUE] });
  assert.equal((await empty.go(['set', 'empty'], ASKED)).exitCode, 0);
  assert.ok(empty.windows[1].text.includes(en.empty));
});

test('names are the ones a register of sign-ins uses, and options of another verb are refused', async (t) => {
  const w = world(t, 'linux');
  for (const good of ['signing-key', 'example.invalid:me@example.invalid', 'npm:example', 'Example', 'example']) assert.equal((await w.go(['set', good], { stdin: true }, { input: VALUE + good })).exitCode, good === 'signing-key' ? 5 : 0, good);
  assert.equal((await w.go(['list'])).secrets.length, 4, 'two names that differ in letter case are two secrets');
  for (const bad of ['', ' x', 'a b', '-x', '../x', 'a/b', "a'b", 'x'.repeat(129)]) await assert.rejects(w.go(['set', bad], { stdin: true }, { input: VALUE }), (e) => e.exitCode === 2, JSON.stringify(bad));
  await assert.rejects(w.go(['check', 'example'], { stdin: true }), /--stdin does not belong to agenv secret check/);
  await assert.rejects(w.go(['show', 'example']), /usage: agenv secret set/, 'no verb prints a value');
  await assert.rejects(w.go(['list', 'extra']), /usage/);
  const elsewhere = await main(['doctor', '--why', 'x'], process.env);
  assert.equal(elsewhere.exitCode, 2);
  assert.match((await main(['--help'], process.env)).text, /^ {2}secret {3}\S/m);
});

test('a profile carries the names alone, and another computer is told which to type', async (t) => {
  const w = world(t, 'linux');
  await w.go(['set', 'example.invalid:me@example.invalid'], { stdin: true }, { input: VALUE });
  await w.go(['set', 'npm:example'], { stdin: true }, { input: VALUE });
  const ctx = { ...w.m, stateRoot: w.m.stateRoot };
  const saved = await readLists({ profile: { sealedSecrets: [] }, ctx, file: () => null });
  assert.deepEqual(saved.values, { sealedSecrets: ['example.invalid:me@example.invalid', 'npm:example'] });
  assert.deepEqual((await readLists({ profile: {}, ctx, file: () => null })).values, {}, 'a profile that does not keep the list gets none');
  const profile = { sealedSecrets: saved.values.sealedSecrets };
  assert.deepEqual((await planLists({ profile, ctx })).desired, []);
  const other = { ...ctx, stateRoot: path.join(w.root, 'another computer') };
  const planned = (await planLists({ profile, ctx: other })).desired;
  assert.deepEqual(planned.map((d) => [d.inputs.item, d.block.code]), [['example.invalid:me@example.invalid', 'person-step'], ['npm:example', 'person-step']]);
  assert.match(planned[1].block.reason, /agenv secret set npm:example --caller/);
  assert.deepEqual((await planLists({ profile, ctx: { ...other, runner: true } })).desired, [], 'a runner is never asked to keep one');
  const schema = JSON.parse(readFileSync(path.join(APP, 'schemas', 'profile-manifest.schema.json'), 'utf8'));
  assert.equal(schema.properties.sealedSecrets.items.pattern, NAME.source, 'the profile takes the names the command takes');
});

test('a load asks a person only for the names this computer does not keep', async (t) => {
  const w = world(t, 'linux');
  await w.go(['set', 'npm:example'], { stdin: true }, { input: VALUE });
  const dataRoot = path.join(w.root, 'profile');
  mkdirSync(dataRoot);
  writeFileSync(path.join(dataRoot, 'manifest.json'), JSON.stringify({ sealedSecrets: ['npm:example', 'npm:absent'] }));
  const preview = await load({ 'data-root': dataRoot }, { ...w.m, arch: 'x64' });
  assert.deepEqual(preview.lists, [{ key: 'sealedSecrets', declared: 2, present: 1, missing: 1 }]);
  assert.deepEqual(preview.plan.actions.map((a) => [a.target, a.blocked.code]), [['sealedSecrets npm:absent', 'person-step']]);
});

test('save refuses the locked records whatever a profile calls them', () => {
  for (const root of [path.win32.join('profile', 'AppData', 'Local'), path.posix.join('profile', '.local', 'state')]) {
    const record = [root, 'show-me-the-env', 'secrets', 'a'.repeat(64) + '.json'].join(root.includes('\\') ? '\\' : '/');
    assert.match(neverSaved(record, 'secrets/agenv/x.json', { keyMaterial: true }), /locked to this computer/);
    assert.match(neverSaved(record, 'configs/x.json'), /locked to this computer/);
  }
  for (const suffix of ['.json', '.json.new']) {
    const custom = '/x/custom-state/secrets/' + 'b'.repeat(64) + suffix;
    assert.match(neverSaved(custom, 'secrets/agenv/x.json', { keyMaterial: true }), /locked to this computer/);
  }
  assert.equal(neverSaved('/x/custom-state/secrets/example.json', 'secrets/example.json', { keyMaterial: true }), null);
  assert.equal(neverSaved('/x/show-me-the-env/keep-running.vbs', 'configs/x.vbs'), null);
});

// A disposable gpg home with one test key, and git set to sign with it.
async function signingWorld(t, options) {
  const w = world(t, process.platform, options);
  const gpg = await gpgProgram({ env: process.env, platform: process.platform });
  if (!gpg) return null;
  const keys = path.join(w.root, 'g');
  mkdirSync(keys, { mode: 0o700 });
  // Git's gpg on Windows reads a home as /c/..., never C:\...
  const shipped = WINDOWS && /[\\/]usr[\\/]bin[\\/]gpg\.exe$/i.test(gpg);
  const config = path.join(w.root, 'gitconfig');
  Object.assign(w.m.env, { GNUPGHOME: shipped ? '/' + keys[0].toLowerCase() + keys.slice(2).replaceAll('\\', '/') : keys, GIT_CONFIG_GLOBAL: config });
  const call = (program, args, input) => spawnSync(program, args, { env: w.m.env, input, encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  const gpgconf = path.join(path.dirname(gpg), 'gpgconf' + path.extname(gpg));
  const lock = () => call(gpgconf, ['--kill', 'gpg-agent']);
  t.after(() => call(gpgconf, ['--kill', 'all']));
  const made = call(gpg, ['--batch', '--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--quick-gen-key', 'test@example.invalid', 'ed25519', 'sign', 'never'], VALUE + '\n');
  assert.equal(made.status, 0, made.stderr);
  const key = call(gpg, ['--with-colons', '--list-secret-keys']).stdout.match(/^fpr:+([0-9A-F]{40}):/m)[1];
  const set = (name, value) => assert.equal(call('git', ['config', '--file', config, name, value]).status, 0);
  set('user.signingkey', key); set('commit.gpgsign', 'true'); set('gpg.program', gpg.replaceAll('\\', '/'));
  Object.assign(w.m.env, gitSettings([['user.signingkey', key], ['commit.gpgsign', 'true'], ['gpg.format', 'openpgp']]));
  const signs = () => call(gpg, ['--batch', '--pinentry-mode', 'error', '--local-user', key, '--detach-sign', '--output', '-', gpg]).status === 0;
  return { ...w, lock, signs };
}

test('the signing key: a wrong passphrase is refused while the agent holds the key, the right one signs, and unlock opens it again', { timeout: 240_000 }, async (t) => {
  // The store is the real one on Windows and the played one elsewhere, so no test touches a person's keychain or keyring.
  const w = await signingWorld(t, { answers: [WRONG, HANGUL, VALUE] });
  if (!w) return t.skip('gpg is not installed');
  w.lock();
  assert.equal(w.signs(), false);
  assert.equal((await w.go(['unlock'])).exitCode, 3, 'nothing is kept yet, so a person is needed');
  // An open key signs whatever passphrase comes with the request, which is how a wrong one would pass.
  spawnSync(await gpgProgram({ env: process.env, platform: process.platform }), ['--batch', '--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--detach-sign', '--output', '-', process.execPath], { env: w.m.env, input: VALUE + '\n', windowsHide: true });
  assert.equal(w.signs(), true);
  const kept = await w.go(['set', 'signing-key'], ASKED);
  assert.equal(kept.exitCode, 0, kept.lines.join('\n'));
  assert.equal(kept.verified, true);
  assert.equal(w.windows.length, 3, 'each refused entry opened the window again');
  assert.equal(w.windows[1].error ?? w.windows[1].text.split('\n\n')[0], en.wrong);
  assert.ok((w.windows[2].error ?? w.windows[2].text).includes(en.wrong + ' ' + en.ascii));
  assert.equal((await w.go(['set', 'signing-key'], { stdin: true }, { input: WRONG })).exitCode, 5);
  assert.equal((await w.go(['unlock'])).status, 'satisfied', 'an open key is left alone');
  w.lock();
  assert.equal(w.signs(), false, 'the restart is played by ending the agent');
  const opened = await w.go(['unlock']);
  assert.equal(opened.status, 'changed', opened.lines.join('\n'));
  assert.ok(opened.lines.some((l) => /default-cache-ttl/.test(l)), 'how long the agent holds it is said');
  assert.equal(w.signs(), true);
  assert.equal((await w.go(['check', 'signing-key'])).verified, true);
  assert.deepEqual([w.leaks(VALUE), w.leaks(WRONG)], [[], []]);
});

test('the sign-in task names agenv alone, is written once and goes with the secret', { skip: !WINDOWS, timeout: 240_000 }, async (t) => {
  const w = await signingWorld(t, {});
  if (!w) return t.skip('gpg is not installed');
  const tasks = [];
  const log = [];
  const tag = (xml, name) => xml.match(new RegExp('<' + name + '>([^<]*)</' + name + '>'))?.[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  w.m.ctx.unlockHost = {
    user: 'EXAMPLE\\someone', launcher: () => ({ current: true }), tasks: async () => tasks,
    async register(name, bytes) {
      log.push('register');
      const xml = bytes.subarray(2).toString('utf16le');
      tasks.splice(0, tasks.length, { name, xml, description: tag(xml, 'Description'), actions: 1, execute: tag(xml, 'Command'), arguments: tag(xml, 'Arguments'), hidden: tag(xml, 'Hidden') === 'true', logon: /<LogonTrigger>/.test(xml), restartCount: Number(tag(xml, 'Count')), restartInterval: tag(xml, 'Interval'), runOnBattery: true, stopOnBattery: false, executionTimeLimit: tag(xml, 'ExecutionTimeLimit') });
      return { ok: true };
    },
    async unregister() { log.push('unregister'); tasks.length = 0; return { ok: true }; },
  };
  assert.equal((await w.go(['install-unlock'])).exitCode, 3, 'there is nothing to open yet');
  assert.equal((await w.go(['set', 'signing-key'], { stdin: true }, { input: VALUE })).exitCode, 0);
  assert.equal((await w.go(['install-unlock'])).status, 'changed');
  assert.equal((await w.go(['install-unlock'])).status, 'satisfied');
  assert.deepEqual(log, ['register'], 'a registration that matches is not written again');
  const argv = splitCommandLine(tasks[0].arguments);
  assert.deepEqual([argv.slice(0, 2), argv.slice(3, 5), argv.slice(-4)], [['//B', '//NoLogo'], ['3', String(seconds('PT1M'))], ['secret', 'unlock', '--state-root', w.m.stateRoot]]);
  assert.equal(holds(tasks[0].xml, VALUE), false);
  const preview = await w.go(['remove', 'signing-key']);
  const gone = await w.go(['remove', 'signing-key'], { approve: preview.preview.digest });
  assert.deepEqual(gone.lines, ['deleted signing-key', 'unregistered agenv-secret-unlock']);
  assert.deepEqual([log, w.leaks(VALUE)], [['register', 'unregister'], []]);
});

test('the Linux unit and the macOS agent retry and register for the signed-in person only', () => {
  const unit = definition('linux', { name: 'agenv-secret-unlock', shim: '/x/agenv-secret-unlock', restart: true }).text;
  assert.match(unit, /^Restart=on-failure\nRestartSec=60$/m);
  assert.match(unit, /^StartLimitIntervalSec=600\nStartLimitBurst=4$/m);
  assert.match(definition('linux', { name: 'agenv-x', shim: '/x/y' }).text, /^Restart=no$/m);
  const mac = commands('darwin', { name: 'agenv-secret-unlock', file: '/x/y' });
  assert.match(mac.register.at(-1), /plutil -lint .*launchctl bootstrap gui\/\$\(id -u\)/);
  assert.ok(Object.values(mac).every(([program]) => program === '/bin/sh'));
});
