import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { holdersOf, signingReport, watchSigning } from '../../src/hooks/signing-agent.mjs';

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const windowsOnly = { skip: process.platform !== 'win32' && 'job objects are a Windows thing' };
const signing = () => ({ gpgconf: 'gpgconf.exe', home: '/c/keys/.gnupg' });
function start(t, options = {}) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true, ...options });
  t.after(() => child.kill());
  return child;
}

// Node keeps its own children in a job that ends them with it, as Codex keeps an MCP server's, so a plain child is the planted agent.
test('an agent that ends with the process that holds its job is said to run inside a session, by name', windowsOnly, async (t) => {
  const inside = start(t);
  const own = 'node ' + process.pid;
  assert.ok((await holdersOf(inside.pid)).includes(own));
  const report = await signingReport({ find: signing, list: async () => [inside.pid] });
  assert.equal(report.ok, false);
  assert.match(report.line, new RegExp('gpg-agent ' + inside.pid + ' runs INSIDE a session, held by .*' + own));
  assert.ok(!(await holdersOf(start(t, { detached: true }).pid)).includes(own));
});

test('an agent no job holds is fine, none at all is not, and a machine that signs nothing with gpg has no line', async () => {
  assert.deepEqual(await signingReport({ find: signing, list: async () => [7], holders: async () => [] }), { ok: true, line: 'signing: gpg-agent 7 runs outside every session' });
  assert.equal((await signingReport({ find: signing, list: async () => [] })).ok, false);
  assert.equal(await signingReport({ find: () => null }), null);
});

test('the watcher leaves an agent that runs alone, and has one started when it ended', async (t) => {
  const lines = [];
  const agents = [start(t), start(t)];
  let asked = 0;
  t.after(watchSigning({ find: signing, ensure: async () => ({ pid: agents[asked++].pid, started: asked > 1 }), every: 20, log: (line) => lines.push(line) }));
  await wait(300);
  assert.equal(asked, 1);
  assert.deepEqual(lines, []);
  agents[0].kill();
  for (let i = 0; i < 200 && !lines.length; i++) await wait(20);
  assert.equal(asked, 2);
  assert.match(lines[0], new RegExp('gpg-agent ' + agents[0].pid + ' ended, so ' + agents[1].pid + ' was started outside every session'));
});

test('a start that fails is said and not tried again at once', async (t) => {
  const lines = [];
  let asked = 0;
  t.after(watchSigning({ find: signing, ensure: async () => { asked++; throw new Error('no'); }, every: 10, retry: 60_000, log: (line) => lines.push(line) }));
  await wait(200);
  assert.equal(asked, 1);
  assert.match(lines.join(), /gpg-agent - no/);
});
