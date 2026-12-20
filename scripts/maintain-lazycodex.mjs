import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { maintainMarketplace } from '../adapters/lazycodex/adapter.mjs';

const [mode, dataRoot] = process.argv.slice(2);
if (!dataRoot || !['Audit', 'Apply'].includes(mode)) throw new Error('maintain-lazycodex.mjs requires Audit or Apply and a profile root');
const profile = JSON.parse(readFileSync(path.join(dataRoot, 'manifest.json'), 'utf8').replace(/^\uFEFF/, ''));
const result = await maintainMarketplace(profile, { home: os.homedir(), platform: process.platform, env: process.env }, { apply: mode === 'Apply' });
process.stdout.write(JSON.stringify(result) + '\n');
