import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { sha256 } from '../src/canonical.mjs';
import { launcherHistory } from '../tools/release/launcher-history.mjs';

test('npm launcher history recognizes the tagged checkout bytes for each launcher path', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenv-launcher-history-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Example', '-c', 'user.email=example@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgSign=false', ...args], { cwd: root, env, stdio: 'pipe' });
  const alpha = 'launchers/alpha.cmd';
  const beta = 'launchers/beta.cmd';
  const tool = 'launchers/tool.cmd';
  const put = (name, text) => writeFileSync(path.join(root, name), text);
  git('init', '-q');
  mkdirSync(path.join(root, 'launchers'));
  put('.gitattributes', '*.cmd text eol=crlf\n');
  put(tool, 'echo tool\n');
  git('add', '.');
  git('commit', '-qm', 'before alpha existed');
  git('tag', 'v1.0.0');
  put(alpha, 'echo first release\r\n');
  git('add', '.');
  git('commit', '-qm', 'first alpha');
  git('tag', 'v1.1.0');
  git('tag', 'v1.1.1');
  put(alpha, 'echo development build\r\n');
  put(beta, 'echo first beta\r\n');
  git('add', '.');
  git('commit', '-qm', 'untagged work');

  assert.deepEqual(launcherHistory(root, [{ windows: alpha }, { windows: beta }, { windows: tool, tool: 'example' }]), {
    [alpha]: [sha256('echo first release\r\n')],
    [beta]: [],
  });
});
