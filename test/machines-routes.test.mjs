import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readRouteSettings as readFleet } from '../src/machines/route-settings.mjs';
import { temp } from './helpers/routes.mjs';

test('settings: relays and tunnels come from the fleet file with their defaults, and a relay to another machine or a tunnel to an unknown runner is refused', (t) => {
  const dir = temp(t, 'fleet-');
  const file = path.join(dir, 'fleet.json');
  const base = { runners: [{ id: 'RUNNER-A', host: 'runner-a.example' }], runnerRoot: 'C:/runner', workspace: dir, agentCli: 'agents/cli/agent.exe', routes: { claude: 'http://127.0.0.1:7001' } };
  const write = (more) => fs.writeFileSync(file, JSON.stringify({ ...base, ...more }));
  write({ relays: [{ port: 7101, upstream: 'http://127.0.0.1:7200', key: 'cli-proxy-api' }, { port: 7102, upstream: 'http://127.0.0.1:7300', logDir: path.join(dir, 'gpt') }], tunnels: [{ runner: 'RUNNER-A', remote: 7001, local: 7101 }] });
  const fleet = readFleet(file);
  assert.deepEqual(fleet.relays, [
    { port: 7101, upstream: 'http://127.0.0.1:7200', key: 'cli-proxy-api', logDir: path.join(dir, 'relay-logs', '7101') },
    { port: 7102, upstream: 'http://127.0.0.1:7300', key: null, logDir: path.join(dir, 'gpt') },
  ]);
  assert.deepEqual(fleet.tunnels, [{ runner: 'RUNNER-A', host: 'runner-a.example', remote: 7001, local: 7101 }]);
  assert.equal(fleet.routesLog, path.join(dir, 'routes.log'));
  write({});
  assert.deepEqual([readFleet(file).relays, readFleet(file).tunnels], [[], []]);
  write({ relays: [{ port: 7101, upstream: 'http://proxy.example:7200', key: 'cli-proxy-api' }] });
  assert.throws(() => readFleet(file), /need relays/);
  write({ tunnels: [{ runner: 'RUNNER-Z', remote: 7001, local: 7101 }] });
  assert.throws(() => readFleet(file), /need tunnels/);
});
