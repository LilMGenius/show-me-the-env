// An offline release server and stand-in commands for the Claude Code tests and QA case.
import { createHash } from 'node:crypto';
import { copyFileSync, linkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { platformKey } from '../../adapters/claude-code/adapter.mjs';

const win = process.platform === 'win32';
export const EXE = win ? 'claude.exe' : 'claude';

// POSIX uses a shebang so the runtime stays in its installed location. Windows needs a PE binary
// for the native route; it runs this code as a preload, as does the npm-style batch shim.
const FAKE = String.raw`
const fs = require('fs'), path = require('path');
const script = process.argv[1] && fs.existsSync(process.argv[1]) && fs.statSync(process.argv[1]).isFile();
const where = script ? process.argv[1] : process.execPath;
const cmd = script ? process.argv.slice(2) : [path.basename(process.argv[1] || ''), ...process.argv.slice(2)];
if (/AnthropicClaude/.test(where)) fs.writeFileSync(process.env.FAKE_MARK, 'desktop started');
if (cmd[0] === '--version') { console.log((process.env.FAKE_VERSION || '2.1.317') + ' (Claude Code)'); process.exit(0); }
if (cmd[0] === 'auth') { console.log(JSON.stringify({ loggedIn: process.env.FAKE_LOGGED_IN === '1', authMethod: process.env.FAKE_LOGGED_IN === '1' ? 'claude.ai' : 'none', apiProvider: process.env.FAKE_PROVIDER || 'firstParty' })); process.exit(process.env.FAKE_LOGGED_IN === '1' ? 0 : 1); }
if (cmd[0] === 'install') { const bin = path.join(process.env.FAKE_HOME, '.local', 'bin'); fs.mkdirSync(bin, { recursive: true }); fs.copyFileSync(where, path.join(bin, process.env.FAKE_EXE)); fs.writeFileSync(path.join(bin, 'installed-version'), cmd[1]); process.exit(0); }
process.exit(9);
`;
const POSIX_CLAUDE = '#!/usr/bin/env node\n' + FAKE;

function place(file, mode) {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true });
  if (!win) { writeFileSync(file, POSIX_CLAUDE, { mode: 0o755 }); return; }
  if (mode === 'exe') { try { linkSync(process.execPath, file); } catch { copyFileSync(process.execPath, file); } return; }
  writeFileSync(path.join(dir, 'claude.cjs'), '');
  writeFileSync(path.join(dir, 'claude.cmd'), '@"%dp0%\\claude.cjs" %*\r\n');
}

export function machine(home, { desktopFirst = false, native = true, mode = 'exe', extra = {} } = {}) {
  const nativeBin = path.join(home, '.local', 'bin');
  const desktopBin = path.join(home, 'AppData', 'Local', 'AnthropicClaude');
  if (native) place(path.join(nativeBin, EXE), mode);
  place(path.join(desktopBin, EXE), mode);
  const dirs = desktopFirst ? [desktopBin, nativeBin] : [nativeBin, desktopBin];
  const windowsEnv = {};
  if (win) {
    const preload = path.join(home, 'fake-claude.cjs');
    writeFileSync(preload, FAKE);
    Object.assign(windowsEnv, { PATHEXT: mode === 'exe' ? '.EXE' : '.CMD', NODE_OPTIONS: '--require ' + preload, SystemRoot: process.env.SystemRoot });
  }
  const env = { PATH: [...dirs, path.dirname(process.execPath)].join(path.delimiter), FAKE_MARK: path.join(home, 'desktop-started'), FAKE_HOME: home, FAKE_EXE: EXE, ...windowsEnv, ...extra };
  // PATH changes are recorded, never written to this machine's real PATH.
  const added = [];
  return { home, env, nativeBin, desktopBin, added, ctx: { env, platform: process.platform, arch: process.arch, home, addToPath: async (d) => { added.push(d); return { changed: true }; } } };
}

// The manifest hashes the same stand-in executable the native route downloads and runs.
export function releases(version, { corrupt = false } = {}) {
  const bytes = win ? readFileSync(process.execPath) : Buffer.from(POSIX_CLAUDE);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const key = platformKey(process.platform, process.arch);
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(url);
    if (url.endsWith('/' + version + '/manifest.json')) return new Response(JSON.stringify({ version, platforms: { [key]: { checksum: corrupt ? 'f'.repeat(64) : sha256, size: bytes.length } } }), { status: 200 });
    if (url.endsWith('/' + version + '/' + key + '/' + EXE)) return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.length) } });
    return new Response('not found', { status: 404 });
  };
  return { fetchImpl, requests };
}
