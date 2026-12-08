import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { modelSettings, pick, THROTTLE_MS } from '../src/machines/model-pick.mjs';
import { workKinds } from '../src/machines/work-kinds.mjs';

const astra = 'gpt-6.2-astra', sol = 'gpt-6.2-sol', grok = 'xai/grok-4.7';
const now = Date.now();
const room = { admission: () => ({ ok: true, why: 'within daily allowance' }), now };
function home(t, disabledModels = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenv-pick-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const settings = modelSettings({}, root);
  for (const file of [settings.modelchk, settings.ladder, settings.routes, settings.omo]) fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(settings.modelchk, '# modelchk\n');
  fs.writeFileSync(settings.ladder, 'process.exit(0)');
  fs.writeFileSync(settings.omo, JSON.stringify({ '[codex]': { agents: { 'lazycodex-worker-medium': { model: 'opus', reasoning: 'medium' } } } }));
  fs.writeFileSync(settings.routes, JSON.stringify({ modelDiscovery: { knownModels: { relay: { ids: [astra, sol, 'gpt-9-fast', 'grok-9'] }, xai: { ids: ['grok-4.7'] }, cpa: { ids: ['claude-opus-9', 'claude-sonnet-9', 'claude-fable-9-2', 'claude-fable-9-10', 'claude-fable-10'] } } }, disabledModels: ['cpa/claude-fable-10', ...disabledModels] }));
  return settings;
}

const sonnet = 'claude-sonnet-5-5';
test('GPT and Grok quota overflow uses exact Sonnet at high for relay work', t => {
  const s = home(t);
  s.whenThrottled = { [sol]: 'opus', [grok]: 'fable' };
  const listModels = () => [sol, grok, sonnet];
  const throttled = { [sol]: now, 'grok-4.7': now };
  for (const work of workKinds.filter(work => [sol, grok].includes(work.routes[0]))) {
    for (const unit of [{ kind: work.kind }, { kind: work.kind, model: work.routes[0], modelPinned: true }]) {
      const p = pick(unit, s, { ...room, throttled, listModels, effortPin: 'xhigh' });
      assert.deepEqual([p.model, p.effort, p.held], [sonnet, 'high', false], work.kind);
      assert.match(p.basis, /relay quota overflow.*cooling down/);
    }
    const recovered = pick({ kind: work.kind }, s, { throttled, listModels, now: now + THROTTLE_MS });
    assert.deepEqual([recovered.model, recovered.held], [work.routes[0], false], work.kind);
  }
});

test('only a model-wide cooldown triggers overflow, and Sonnet still needs admission and discovery', t => {
  const s = home(t), unit = { kind: 'engineering', model: sol, routeKey: 'relay-a' };
  const throttled = { [sol]: now }, listModels = () => [sol, grok, sonnet];
  const scoped = { 'route:relay-a': now };
  for (const marks of [{}, throttled]) {
    const p = pick(unit, s, { ...room, throttled: marks, throttledScopes: scoped, listModels });
    assert.deepEqual([p.model, p.held], [sol, true]);
  }
  assert.match(pick(unit, s, { ...room, listModels: () => [sonnet] }).why, /unavailable in the live/);
  assert.match(pick(unit, home(t, [sonnet]), { ...room, throttled, listModels }).why, /claude-sonnet-5-5 unavailable/);
  assert.match(pick(unit, s, { ...room, throttled }).why, /claude-sonnet-5-5 unavailable/, 'another Sonnet version is not a substitute');
  assert.match(pick(unit, s, { ...room, throttled: { ...throttled, sonnet: now }, listModels }).why, /claude-sonnet-5-5 cooling down/);
  const denied = pick(unit, s, { ...room, throttled, listModels, admission: model => {
    assert.equal(model, sonnet);
    return { ok: false, why: 'no daily allowance' };
  } });
  assert.deepEqual([denied.model, denied.held, denied.why], [sonnet, true, 'no daily allowance']);
});

test('kind outranks a stale opus default, visual mark and visual skills; log the inference', t => {
  const settings = home(t);
  for (const [u, kind, model, effort] of [
    [{ title: 'Windows service PR upstream', model: 'opus' }, 'upstream-pr', sol, 'high'],
    [{ title: 'Shelf status tabs: draft count', visual: true, skills: ['studio:uiux'] }, 'ui-fix', sol, 'high'],
    [{ title: 'Review an architecture change' }, 'review-gate', sol, 'high'],
    [{ title: 'Implement the approved architecture' }, 'engineering', sol, 'high'],
    [{ title: 'Architecture implementation' }, 'engineering', sol, 'high'],
    [{ title: '아키텍처 설계 구현' }, 'engineering', sol, 'high'],
    [{ title: 'Decide the service architecture' }, 'architecture', 'opus', 'medium'],
    [{ title: 'Summarize the architecture decision', files: ['out/'] }, 'read-summary', grok, 'xhigh'],
    [{ title: 'High-reasoning design for the engine' }, 'creative-design', 'claude-fable-9-10', 'high'],
    [{ files: ['src/tab.tsx'], visual: true }, 'ui-fix', sol, 'high'],
    [{ title: 'close evidence', files: ['out/'] }, 'ledger-evidence', grok, 'xhigh'],
    [{ title: 'close evidence', files: ['package.json'] }, 'engineering', sol, 'high'],
    [{ title: 'A mixed batch of open items' }, 'engineering', sol, 'high'],
    [{ kind: 'release-history', title: 'Original brand copy' }, 'release-history', sol, 'high'],
  ]) {
    const p = pick(u, settings, room);
    assert.deepEqual([p.kind, p.model, p.effort, p.held], [kind, model, effort, false]);
    assert.match(p.basis, u.kind ? /explicit/ : /inferred/);
  }
  assert.equal(pick({ kind: 'typo' }, settings, room).held, true);
});

test('missing or exhausted budget holds Claude including pinned Opus and Fable; other kinds do not consult it', t => {
  const s = home(t);
  for (const [unit, model] of [[{ kind: 'architecture', model: 'opus', modelPinned: true }, 'opus'], [{ kind: 'brand-copy' }, 'claude-fable-9-10']]) {
    assert.equal(pick(unit, s).held, true);
    const p = pick(unit, s, { admission: () => ({ ok: false, why: 'no daily allowance' }) });
    assert.deepEqual([p.model, p.held, p.why], [model, true, 'no daily allowance']);
    assert.equal(pick(unit, s, room).held, false);
  }
  assert.equal(pick({ kind: 'bug-fix', model: 'opus', modelPinned: true }, s, room).held, true);
  assert.equal(pick({ kind: 'engineering' }, s, { admission: () => assert.fail('not Claude') }).model, sol);
  assert.equal(pick({ kind: 'creative-design' }, s, { ...room, effortPin: 'low' }).effort, 'high');
});

test('verified exhaustion admits easy work, not a blanket automatic transfer; the owner can still assign a GPT bug fix', t => {
  const s = home(t), depleted = { depleted: true };
  const u = { kind: 'bug-fix', model: 'opus' };
  assert.equal(pick(u, s, depleted).held, true);
  assert.equal(pick({ ...u, model: sol }, s, depleted).held, false);
  for (const kind of ['source-tidy', 'read-summary', 'ledger-evidence', 'research']) assert.equal(pick({ kind }, s, depleted).held, false);
  assert.equal(pick({ kind: 'brand-copy', model: astra }, s, depleted).held, false);
  assert.equal(pick({ kind: 'brand-copy' }, s, depleted).held, true);
});

test('an explicit non-Claude row keeps its eligible route, even when it is the default; a hot pin holds', t => {
  const s = home(t);
  for (const model of [sol, grok]) {
    const u = { kind: model === grok ? 'read-summary' : 'bug-fix', model };
    assert.equal(pick(u, s).model, model);
    assert.equal(pick(u, s, { now, throttled: { [model]: now } }).held, true);
  }
});

test('throttle: a route-key hold skips that route only until cooldown, without falling off an explicit pin', t => {
  const s = home(t);
  const row = { kind: 'source-tidy', model: grok, routeKey: 'relay-a' };
  const opts = { now, throttledScopes: { 'route:relay-a': now } };
  for (const [unit, at, held] of [[row, now, true], [{ ...row, routeKey: 'relay-b' }, now, false], [{ ...row, routeKey: undefined }, now, false], [row, now + THROTTLE_MS, false]]) {
    const picked = pick(unit, s, { ...opts, now: at });
    assert.deepEqual([picked.model, picked.held], [grok, held]);
  }
});

test('an inferred ordinary kind keeps an existing row pin instead of substituting its automatic pick', t => {
  const s = home(t), unit = { title: 'A mixed batch of open items', files: ['src/main.mjs'] };
  for (const [model, expected] of [[sol, sol], ['opus', 'opus'], ['sonnet', 'sonnet']]) {
    const pinned = { ...unit, model, modelPinned: true };
    assert.deepEqual([pick(pinned, s, room).model, pick(pinned, s, room).held], [expected, false]);
    if (model === sol) continue; // Relay pins use the same quota overflow as ordinary picks.
    const hot = pick(pinned, s, { now, throttled: { [model]: now } });
    assert.equal(hot.model, expected);
    assert.match(hot.why, /429/);
  }
  assert.equal(pick({ ...unit, model: 'opus' }, s, room).model, sol);
  assert.equal(pick({ ...unit, model: 'gpt-9-fast', modelPinned: true }, s, room).held, true);
  assert.equal(pick({ title: 'Original brand copy', model: 'gpt-9-fast' }, s, room).held, true);
});

test('the fallback skips hot/disabled rungs, respects the quality floor, and comes back after cooldown', t => {
  const s = home(t); s.whenThrottled = { [grok]: sol, 'claude-fable-9-10': astra };
  const cheap = { kind: 'engineering' }, opts = { now, throttled: { [sol]: now } };
  assert.equal(pick(cheap, s, opts).held, true);
  assert.equal(pick({ kind: 'source-tidy' }, s, { now, throttled: { [grok]: now - THROTTLE_MS } }).model, grok);
  assert.equal(pick({ kind: 'ops-stability' }, home(t, ['relay/' + sol]), room).held, true);
  assert.equal(pick({ kind: 'source-tidy' }, home(t, [grok])).held, true);
  assert.equal(pick({ kind: 'brand-copy' }, s, { ...room, throttled: { 'claude-fable-9-10': now } }).model, astra);
});

test('a fresh paired kind decision ranks permitted models only; expired or unrelated decisions cannot promote Claude', t => {
  const s = home(t), file = path.join(path.dirname(s.routes), 'decision.json');
  s.decisions = [file];
  fs.writeFileSync(file, JSON.stringify({ tasks: { 'runner-coding': { ladder: ['opus'] }, 'runner-bug-fix': { ladder: ['opus', sol], rejudgeBy: '2099-01-01' } } }));
  assert.equal(pick({ kind: 'bug-fix' }, s).model, sol);
  fs.writeFileSync(s.ladder, "console.log('due for re-judging: runner-bug-fix'); process.exit(1)");
  assert.equal(pick({ kind: 'bug-fix' }, s).model, sol);
  fs.rmSync(s.modelchk); assert.throws(() => pick({}, s), /modelchk/);
  fs.writeFileSync(s.modelchk, '# modelchk'); fs.rmSync(s.ladder); assert.throws(() => pick({}, s), /model-ladder/);
});


// 2026-12-05 22:08: opencodex's config listed no openai model (its openai discovery row had held no id since 12-02) while its
// /v1/models served gpt-6.2-sol, and the watcher held every GPT unit as 'gpt-6.2-sol unavailable' with 46 seats free.
function openaiUnlisted(t) {
  const s = home(t);
  fs.writeFileSync(s.routes, JSON.stringify({ modelDiscovery: { knownModels: { openai: { ids: [] }, cpa: { ids: ['claude-opus-9'] }, xai: { ids: ['grok-4.7'] } } }, disabledModels: ['gpt-6.1-sol', 'xai/grok-4.6'] }));
  return s;
}
const mixed = { title: 'A mixed batch of open items', model: sol };

test('a GPT row model opencodex serves is picked though its discovery rows list no openai model', t => {
  const s = openaiUnlisted(t);
  const p = pick(mixed, s, { ...room, listModels: () => [sol, sol + '--fast', 'cpa/claude-opus-9', grok] });
  assert.deepEqual([p.model, p.held], [sol, false]);
  const gone = pick(mixed, home(t), { ...room, listModels: () => ['cpa/claude-opus-9'] });
  assert.equal(gone.held, true); assert.match(gone.why, /gpt-6\.2-sol unavailable.*live opencodex list/);
  assert.equal(pick({ ...mixed, model: 'gpt-6.1-sol' }, s, { ...room, listModels: () => ['gpt-6.1-sol'] }).held, true);
});

test('an unreadable model list keeps the row model with an alert instead of holding the queue', t => {
  const s = openaiUnlisted(t);
  const p = pick(mixed, s, { ...room, listModels: () => null });
  assert.deepEqual([p.model, p.held], [sol, false]);
  assert.match(p.alert, /model list unreadable/);
  assert.equal(pick({ ...mixed, model: 'gpt-6.1-sol' }, s, { ...room, listModels: () => null }).held, true);
  fs.writeFileSync(s.routes, '{ not json');
  const q = pick(mixed, s, { ...room, listModels: () => null });
  assert.deepEqual([q.model, q.held], [sol, false]);
  assert.equal(pick(mixed, s, room).held, true);
});

// Let the fixture respond even when testing the old synchronous watcher client.
async function readLive(base, token) {
  const module = new URL('../src/machines/model-pick.mjs', import.meta.url).href;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
    `import { liveModels } from ${JSON.stringify(module)}; console.log(JSON.stringify(await liveModels(...JSON.parse(process.argv[1]))));`,
    JSON.stringify([base, token])]);
  return JSON.parse(stdout);
}

async function fakeList(t) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    if (req.url !== '/v1/models') return res.writeHead(404).end();
    if (req.headers.authorization !== 'Bearer fixture-token' || req.headers['x-api-key'] !== 'fixture-token') {
      return res.writeHead(401).end('untrusted body');
    }
    res.end(JSON.stringify({ data: [{ id: astra }, { id: sol }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { base: 'http://127.0.0.1:' + server.address().port, server, requests };
}

test('liveModels reads the authenticated list from a base with or without /v1', async t => {
  const { base, requests } = await fakeList(t);
  for (const suffix of ['', '/v1/']) {
    const read = await readLive(base + suffix, 'fixture-token');
    assert.deepEqual(requests, Array(requests.length).fill('/v1/models'));
    assert.deepEqual(read, { endpoint: base + '/v1/models', status: 200, ids: [astra, sol] });
  }
  assert.equal(requests.length, 2);
});

test('liveModels names unauthorized, unreachable and missing relay causes', async t => {
  const { base, server } = await fakeList(t);
  const rejected = await readLive(base, 'wrong-fixture-token');
  assert.deepEqual(rejected, { endpoint: base + '/v1/models', status: 401, error: 'unauthorized' });
  await new Promise(resolve => server.close(resolve));
  const unreachable = await readLive(base, 'fixture-token');
  assert.deepEqual(unreachable, { endpoint: base + '/v1/models', status: null, error: 'ECONNREFUSED' });
  assert.deepEqual(await readLive(null, 'fixture-token'), { endpoint: null, status: null, error: 'no routes.gpt configured' });
});

// Founder rulings 2026-12-05 07:32, 07:41 and 07:42, against docs/daedal/MODEL-ROUTING.md.
// The work-kind table owns route order and effort; ordinary work is Sol high, and the simplest
// kinds are Grok 4.7 at xhigh (high at least).
test('ordinary work is Sol at high and a doc row no longer defaults to Astra', t => {
  const s = home(t);
  for (const kind of ['engineering', 'bug-fix', 'test-repair', 'ops-stability', 'review-gate', 'research', 'ontology-cleanup', 'game-harness', 'upstream-pr', 'ui-fix', 'release-history']) {
    const p = pick({ kind, title: 'tidy the docs' }, s, room);
    assert.deepEqual([p.model, p.effort, p.held], [sol, 'high', false], kind);
    assert.equal(p.model === astra, false);
  }
  const doc = pick({ title: 'tidy the source list', files: ['docs/notes.md'] }, s, room);
  assert.equal(doc.kind, 'source-tidy');
  assert.notEqual(doc.model, astra);
});

test('art and sound judgment accepts pinned Opus high when Fable has no weekly remainder', t => {
  const s = home(t);
  fs.writeFileSync(s.omo, JSON.stringify({ '[codex]': { agents: {} } }));
  const kind = 'art-sound-judgment', fable = 'claude-fable-9-10';
  const noFableRoom = { now, admission: model => model === fable
    ? { ok: false, why: 'Claude weekly remainder 0.00 points available' }
    : { ok: true, why: 'Claude weekly remainder 10.00 points available' } };

  const opus = pick({ kind, model: 'opus', modelPinned: true }, s, noFableRoom);
  assert.equal(opus.held, false, opus.why);
  assert.deepEqual([opus.model, opus.effort], ['opus', 'high']);
  const fablePin = { kind, model: 'fable' };
  const held = pick(fablePin, s, noFableRoom);
  assert.equal(held.held, true);
  assert.match(held.why, /weekly remainder 0\.00/);
  const allowed = pick(fablePin, s, room);
  assert.deepEqual([allowed.model, allowed.effort, allowed.held], [fable, 'high', false]);
});

test('sound judgment defaults to Opus high and can fall back to Fable, not Astra', t => {
  const s = home(t);
  fs.writeFileSync(s.omo, JSON.stringify({ '[codex]': { agents: {} } }));
  const unit = { title: 'Judge the sound direction' };
  const picked = pick(unit, s, room);
  assert.deepEqual([picked.kind, picked.model, picked.effort, picked.held], ['art-sound-judgment', 'opus', 'high', false]);
  const fallback = pick(unit, s, { ...room, throttled: { opus: now } });
  assert.deepEqual([fallback.model, fallback.effort, fallback.held], ['claude-fable-9-10', 'high', false]);
  const astraPin = pick({ ...unit, model: astra }, s, room);
  assert.equal(astraPin.held, true);
  assert.match(astraPin.why, /conflicts with kind art-sound-judgment/);
});

test('creative design and brand copy are Fable, and Astra runs only when Fable cannot', t => {
  const s = home(t);
  for (const kind of ['creative-design', 'brand-copy']) {
    const p = pick({ kind }, s, room);
    assert.equal(p.model, 'claude-fable-9-10');
    assert.equal(p.effort, 'high');
  }
  const fallen = pick({ kind: 'creative-design' }, s, { ...room, throttled: { 'claude-fable-9-10': now } });
  assert.deepEqual([fallen.model, fallen.effort, fallen.held], [astra, 'high', false]);
  assert.match(fallen.basis, /429/);
  const gone = pick({ kind: 'brand-copy' }, home(t, ['cpa/claude-fable-9-10', 'cpa/claude-fable-9-2']), room);
  assert.equal(gone.model, astra);
  assert.equal(pick({ kind: 'engineering', model: astra }, s, room).held, true);
});

test('the simplest kinds run grok-4.7 at xhigh, and never below high', t => {
  const s = home(t);
  for (const kind of ['read-summary', 'ledger-evidence', 'source-tidy']) {
    const plain = pick({ kind }, s, room);
    assert.deepEqual([plain.model, plain.effort], [grok, 'xhigh'], kind);
    const low = pick({ kind, effort: 'low' }, s, { ...room, effortPin: 'low' });
    assert.equal(low.effort, 'high');
    const named = pick({ kind, model: 'grok-4.7', effort: 'medium' }, s, { ...room, effortPin: 'medium' });
    assert.deepEqual([named.model, named.effort, named.held], [grok, 'high', false]);
    const kept = pick({ kind, effort: 'max' }, s, { ...room, effortPin: 'max' });
    assert.equal(kept.effort, 'xhigh');
  }
  const capped = home(t);
  fs.writeFileSync(capped.omo, JSON.stringify({ '[codex]': { agents: { g: { model: 'xai/grok-4.7', reasoning: 'high' } } } }));
  assert.equal(pick({ kind: 'read-summary' }, capped, room).effort, 'high');
  assert.equal(pick({ kind: 'engineering', effort: 'low' }, s, { ...room, effortPin: 'low' }).effort, 'low');
});

test('an explicit row pin wins, and a pin the kind does not allow holds', t => {
  const s = home(t);
  const pinned = pick({ kind: 'engineering', model: sol, modelPinned: true, effort: 'medium' }, s, { ...room, effortPin: 'medium' });
  assert.deepEqual([pinned.model, pinned.effort, pinned.held], [sol, 'medium', false]);
  const grokPin = pick({ kind: 'read-summary', model: grok, modelPinned: true }, s, room);
  assert.deepEqual([grokPin.model, grokPin.effort], [grok, 'xhigh']);
  const refused = pick({ kind: 'engineering', model: astra, modelPinned: true }, s, room);
  assert.equal(refused.held, true);
  assert.match(refused.why, /conflicts/);
  const old = pick({ title: 'A mixed batch of open items', model: 'opus' }, s, room);
  assert.equal(old.model, sol);
});

test('a throttled route takes its fallback, and an empty model list keeps the named model', t => {
  const s = home(t);
  s.whenThrottled = { [grok]: sol, 'claude-fable-9-10': astra };
  const cooled = pick({ kind: 'source-tidy' }, s, { now, throttled: { [grok]: now } });
  assert.equal(cooled.held, true);
  const back = pick({ kind: 'source-tidy' }, s, { now, throttled: { [grok]: now - THROTTLE_MS } });
  assert.deepEqual([back.model, back.effort], [grok, 'xhigh']);
  const creative = pick({ kind: 'creative-design' }, s, { ...room, now, throttled: { 'claude-fable-9-10': now } });
  assert.equal(creative.model, astra);
  const unread = pick({ title: 'A mixed batch of open items', model: sol }, openaiUnlisted(t), { ...room, listModels: () => null });
  assert.deepEqual([unread.model, unread.held], [sol, false]);
  assert.match(unread.alert, /unreadable/);
  const empty = pick({ kind: 'bug-fix' }, openaiUnlisted(t), { ...room, listModels: () => [] });
  assert.equal(empty.held, true);
  assert.match(empty.why, /unavailable/);
});

