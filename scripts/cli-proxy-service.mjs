#!/usr/bin/env node
// What the cli-proxy-api adapter says about the service on this machine and does for it, for the
// PowerShell scripts that maintain, repair and verify it (Invoke-CpaService in cli-proxy-service.ps1), so one owner
// decides which program the startup entry runs.
//   state     who the entry belongs to and what would keep the next sign-in from starting it
//   repair    set the adapter's own entry right, starting and stopping nothing
//   start     repair, then start it and wait for its port
//   latest    the newest release
//   update    install that release and select it for the next start; what runs now keeps running
// Prints one JSON object. A failure is { error } with exit 1.
import os from 'node:os';
import { adapter, repairService, resolveRelease, serviceState } from '../adapters/cli-proxy-api/adapter.mjs';
import { applyOperation } from '../src/lifecycle-apply.mjs';

const ctx = { platform: process.platform, arch: process.arch, home: os.homedir(), env: process.env };
const latest = async () => (await resolveRelease(ctx)).version;
const settled = (r) => { if (!['changed', 'satisfied'].includes(r.status)) throw new Error(r.summary); return { status: r.status }; };
const actions = {
  state: () => serviceState(ctx),
  repair: async () => settled(await repairService(ctx)),
  start: async () => { settled(await repairService(ctx)); return settled(await applyOperation(adapter, 'service', ctx, { state: 'running' })); },
  latest: async () => ({ version: await latest() }),
  update: async () => { const version = await latest(); return { ...settled(await applyOperation(adapter, 'update', ctx, { version, restart: false })), version }; },
};

const action = actions[process.argv[2]];
if (!action || process.argv.length !== 3) { console.log(JSON.stringify({ error: 'usage: cli-proxy-service.mjs ' + Object.keys(actions).join('|') })); process.exit(2); }
try { console.log(JSON.stringify(await action())); } catch (e) { console.log(JSON.stringify({ error: e.message })); process.exitCode = 1; }
