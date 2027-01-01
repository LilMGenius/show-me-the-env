import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../bin/agenv.mjs';
import { powershellCommand } from '../src/machines/transport.mjs';
import { parseSpecs, readSpecs, registerRow, SPECS_MARKER, specsScript } from '../src/machines/specs.mjs';
import { upsertMachine } from '../src/machines/register.mjs';
import { run } from '../src/runtime.mjs';

// What a machine says about itself and the private register that keeps a row per machine. Every machine and register here is
// invented; the one real read (this machine's own CIM data) asserts shapes only and never writes a value anywhere.
const windowsOnly = { skip: process.platform !== 'win32' && 'the specification is read with Windows CIM classes' };

test('a failed reading gives why ssh failed, never the advice ssh prints ahead of it', async () => {
  const said = ['** WARNING: connection is not using a post-quantum key exchange algorithm.', '** This session may be vulnerable.', 'ssh: connect to host spare port 22: Connection timed out', ''].join('\n');
  const command = { executable: process.execPath, args: ['-e', 'process.stderr.write(' + JSON.stringify(said) + '); process.exit(255)'] };
  await assert.rejects(readSpecs(command), { message: 'The machine could not be asked for its specification (ssh: connect to host spare port 22: Connection timed out).' });
});
const SPECS = {
  maker: 'Acme', model: 'Laptop 15', family: 'Laptop', ramGB: 32, cpu: { name: 'Acme CPU 9', cores: 8, threads: 16 },
  os: { caption: 'Microsoft Windows 11 Pro', version: '10.0.26200' }, osInstalled: '2026-01-02', bios: { version: '1.2', date: '2025-12-01' },
  gpus: [{ name: 'Acme GPU', driver: '1.0' }], disks: [{ model: 'Acme SSD', gb: 512 }], volumes: [{ drive: 'C:', freeGB: 300, totalGB: 476 }],
  memoryModules: [{ gb: 16, mhz: 5600, maker: 'Acme' }, { gb: 16, mhz: 5600, maker: 'Acme' }], display: '1920x1080@60',
  adapters: [{ name: 'Acme Wi-Fi 6', speed: '1.2 Gbps' }], winget: true,
};
const scratch = (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenv-specs-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return dir;
};

const sentCommand = async (script) => {
  const command = await powershellCommand({ host: 'lab', ssh: 'ssh', script });
  const remote = command.args.at(-1);
  return { command, remote, launcher: Buffer.from(remote.split(' ').at(-1), 'base64').toString('utf16le') };
};

test('the full read reaches another machine inside a command cmd.exe accepts, and nothing waits on standard input', async () => {
  const { command, remote } = await sentCommand(specsScript());
  assert.equal(command.input, undefined);
  assert.ok(remote.length <= 8191, 'the command is ' + remote.length + ' characters');
});

test('a script too long for the command line runs on Windows PowerShell as it was written', windowsOnly, async () => {
  const script = "$ErrorActionPreference = 'Stop'\n" + '# padding\n'.repeat(900) + "'한글 ' + \"$(1 + 1)\" + ' quoted'";
  const { launcher } = await sentCommand(script);
  assert.ok(!launcher.includes('# padding'), 'the script travels packed');
  const local = await powershellCommand({ host: 'local', script: '[Console]::OutputEncoding = [Text.Encoding]::UTF8; ' + launcher });
  const ran = await run({ ...local, timeoutMs: 60_000 });
  assert.equal(ran.stdout.text.trim(), '한글 2 quoted');
});

test('the specification line is read from output that carries other text around it, and a missing or broken line is an error', () => {
  const noisy = 'WARNING: something\n' + SPECS_MARKER + JSON.stringify(SPECS) + '\nmore\n';
  assert.deepEqual(parseSpecs(noisy), SPECS);
  assert.throws(() => parseSpecs('nothing here'), /did not answer/);
  assert.throws(() => parseSpecs(SPECS_MARKER + '{"ramGB":'), /did not answer/);
  assert.throws(() => parseSpecs(SPECS_MARKER + '{"model":"x"}'), /memory|ramGB/);
});

test('registration distinguishes an idle port, a selected link and a nonphysical route without retaining volatile readings', () => {
  const sample = { ...SPECS, routes: { ipv4: 'Acme Wi-Fi', ipv6: 'other' }, board: 'Model-14', chassis: 2,
    videoMemory: [{ name: 'GPU', mib: 16384 }], adapters: [
      { name: 'Acme 2.5GbE', media: '802.3', status: 'Disconnected', speed: '0 bps' },
      { name: 'Acme Wi-Fi', media: 'Native 802.11', status: 'Up', speed: '300 Mbps', ssid: 'private' }],
    volumes: [{ drive: 'C:', disk: 0, model: 'SSD', bus: 'NVMe', fs: 'NTFS', totalGB: 480, freeGB: 220 }] };
  const row = registerRow(sample, { id: 'test', host: 'runner' });
  assert.deepEqual(row.hardware.routes, sample.routes);
  assert.equal(row.hardware.volumes[0].disk, 0);
  assert.equal(row.hardware.adapters.length, 2);
  assert.equal(row.hardware.videoMemory[0].mib, 16384);
  assert.doesNotMatch(JSON.stringify(row), /private|freeGB|300 Mbps/);
  assert.equal(row.network, 'Acme 2.5GbE; Acme Wi-Fi');
});

test('a register row says in words what the machine has, and carries no serial number, user name or address', () => {
  const row = registerRow(SPECS, { id: 'lab-1', host: 'lab', now: new Date('2026-11-30T01:00:00Z') });
  assert.deepEqual(row, {
    id: 'lab-1', model: 'Acme Laptop 15', os: 'Microsoft Windows 11 Pro 10.0.26200', memoryGB: 32, cpu: 'Acme CPU 9, 8 cores, 16 threads',
    memory: '2 x 16 GB at 5600 MHz', gpu: 'Acme GPU', storage: 'Acme SSD 512 GB', display: '1920x1080@60', network: 'Acme Wi-Fi 6 1.2 Gbps',
    host: 'lab', source: 'agenv machine specs, read 2026-11-30',
  });
  assert.ok(!/serial|user/i.test(JSON.stringify(SPECS) + JSON.stringify(row)));
});

test('a new machine is added, the same machine read again writes nothing, and a changed value updates only what the reading owns', (t) => {
  const dir = scratch(t);
  const file = path.join(dir, 'machines.json');
  const first = registerRow(SPECS, { id: 'lab-1', host: 'lab', now: new Date('2026-11-30T01:00:00Z') });
  assert.deepEqual(upsertMachine(file, first), { action: 'added', changed: true, fields: Object.keys(first) });
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { machines: [first] });
  const stamp = new Date('2026-01-01T00:00:00Z');
  utimesSync(file, stamp, stamp);
  assert.deepEqual(upsertMachine(file, first), { action: 'unchanged', changed: false, fields: [] });
  assert.equal(statSync(file).mtimeMs, stamp.getTime(), 'the file is not rewritten when nothing differs');

  // A row somebody kept by hand: fields the reading does not own stay, and so do the other rows and the note.
  const kept = { ...first, place: 'the desk', role: 'test runner', reach: 'ssh', state: 'active', attached: { at: 'x' }, extra: 1 };
  const other = { id: 'other', model: 'Other' };
  writeFileSync(file, JSON.stringify({ note: 'kept', machines: [other, kept] }, null, 2) + '\n');
  const more = registerRow({ ...SPECS, ramGB: 64 }, { id: 'lab-1', host: 'lab', now: new Date('2026-12-01T00:00:00Z') });
  assert.deepEqual(upsertMachine(file, more), { action: 'updated', changed: true, fields: ['memoryGB', 'source'] });
  const after = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(after.note, 'kept');
  assert.deepEqual(after.machines[0], other);
  assert.deepEqual(after.machines[1], { ...kept, memoryGB: 64, source: 'agenv machine specs, read 2026-12-01' });
});

test('a register that is not the expected shape is refused and left as it was', (t) => {
  const dir = scratch(t);
  const file = path.join(dir, 'machines.json');
  writeFileSync(file, '{"machines": "oops"}');
  assert.throws(() => upsertMachine(file, { id: 'a' }), /machines/);
  assert.equal(readFileSync(file, 'utf8'), '{"machines": "oops"}');
  writeFileSync(file, 'not json');
  assert.throws(() => upsertMachine(file, { id: 'a' }), /not valid JSON/);
  assert.throws(() => upsertMachine(path.join(dir, 'x.json'), { model: 'no id' }), /id/);
});

test('this machine answers its own specification with the shapes a row needs', windowsOnly, async () => {
  const specs = await readSpecs(await powershellCommand({ host: 'local', script: specsScript() }));
  assert.ok(specs.ramGB > 0 && specs.cpu.threads > 0 && specs.os.caption && specs.os.version);
  assert.ok(Array.isArray(specs.gpus) && Array.isArray(specs.disks) && Array.isArray(specs.memoryModules));
  assert.ok(!('serial' in specs) && !('user' in specs) && !('userName' in specs));
});

test('register through the command reads the machine and writes its row into the register named, nothing else', windowsOnly, async (t) => {
  const dir = scratch(t);
  const register = path.join(dir, 'private', 'machines.json');
  const env = { AGENV_STATE_ROOT: path.join(dir, 'state') };
  const out = await main(['machine', 'register', '--host', 'local', '--id', 'self', '--place', 'test bench', '--register', register], env);
  assert.equal(out.exitCode, 0, out.text);
  const row = JSON.parse(readFileSync(register, 'utf8')).machines[0];
  assert.deepEqual([row.id, row.place, row.host], ['self', 'test bench', os.hostname()]);
  assert.ok(row.memoryGB > 0 && row.cpu && row.os);
  const again = await main(['machine', 'register', '--host', 'local', '--id', 'self', '--register', register], env);
  assert.match(again.text, /already|unchanged|nothing/i);
  assert.equal((await main(['machine', 'register', '--host', 'local', '--register', register], env)).exitCode, 2);
  assert.ok(!existsSync(path.join(dir, 'state', 'machine', 'serve.json')));
  const shown = await main(['machine', 'specs', '--host', 'local'], env);
  assert.equal(shown.exitCode, 0);
  assert.match(shown.text, /GB/);
});
