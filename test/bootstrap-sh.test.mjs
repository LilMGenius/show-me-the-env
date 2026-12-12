// scripts/bootstrap.sh checks the POSIX prerequisites and hands the rest to bootstrap.ps1. It is run here with stand-in commands on
// PATH that record their arguments, so the test reaches no network and installs nothing.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/bootstrap.sh');
const win = process.platform === 'win32';
// Git for Windows' usr/bin/bash keeps the PATH it is given; its bin/bash wrapper puts its own folders ahead of it.
const bash = win ? path.join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git', 'usr', 'bin', 'bash.exe') : '/bin/bash';
const system = win ? [path.dirname(bash)] : ['/usr/bin', '/bin'];

test('bootstrap.sh installs no agent the profile did not name and hands the rest to bootstrap.ps1', { skip: existsSync(bash) ? false : 'no bash at ' + bash }, () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-bootstrap-sh-'));
  try {
    const bin = path.join(root, 'bin'), log = path.join(root, 'calls.log');
    mkdirSync(bin);
    const stub = (name, body) => { const f = path.join(bin, name); writeFileSync(f, '#!/bin/sh\nprintf "%s\\n" "' + name + ' $*" >> "$STUB_LOG"\n' + body + '\n'); chmodSync(f, 0o755); };
    for (const name of ['npm', 'git', 'curl', 'brew']) stub(name, 'exit 0');
    stub('node', 'exit 1');
    stub('pwsh', 'case "$*" in *PSVersion*) echo 7.5.0 ;; esac; exit 0');
    const env = { ...process.env, STUB_LOG: log };
    for (const k of Object.keys(env)) if (/^(path|agenv_data_root)$/i.test(k)) delete env[k];
    env.PATH = [bin, ...system].join(path.delimiter);
    const r = spawnSync(bash, [SCRIPT, '-DryRun'], { encoding: 'utf8', windowsHide: true, env, timeout: 60_000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    assert.ok(calls.some((c) => /^pwsh -NoProfile -File .*bootstrap\.ps1 -DryRun$/.test(c)), calls.join('\n'));
    assert.deepEqual(calls.filter((c) => /^(curl|brew) /.test(c)), [], 'nothing was downloaded or installed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
