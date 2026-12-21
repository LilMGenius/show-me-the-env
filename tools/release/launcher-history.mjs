// Render the npm package's launcher history from release tags. The runtime can then identify a
// previous package's Desktop hardlink even after npm removes the retired directory.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../../src/canonical.mjs';

function releaseGit(root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  return (args, input) => execFileSync('git', args, { cwd: root, env, input, maxBuffer: 32 * 1024 * 1024 });
}

export function launcherHistory(root, launchers) {
  const git = releaseGit(root);
  if (git(['rev-parse', '--is-shallow-repository']).toString().trim() !== 'false') {
    throw new Error('Full Git history is required to package prior desktop launcher versions');
  }
  const tags = git(['tag', '--merged', 'HEAD', '--list', 'v*']).toString().split(/\r?\n/)
    .filter((name) => /^v\d+\.\d+\.\d+$/.test(name));
  if (!tags.length) throw new Error('No release tags are available to package desktop launcher history');
  const names = launchers.filter(({ tool }) => !tool).map(({ windows }) => windows);
  if (!names.length) return {};
  const paths = tags.flatMap((tag) => names.map((name) => tag + ':' + name));
  const objects = git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], paths.join('\n') + '\n')
    .toString().trimEnd().split(/\r?\n/);
  if (objects.length !== paths.length) throw new Error('Incomplete Git reply for desktop launcher history');
  const blobs = new Map(names.map((name) => [name, new Set()]));
  for (const [index, entry] of objects.entries()) {
    if (entry === paths[index] + ' missing') continue;
    const match = /^([a-f0-9]+) blob$/.exec(entry);
    if (!match) throw new Error('Expected a launcher file at ' + paths[index] + ': ' + entry);
    blobs.get(names[index % names.length]).add(match[1]);
  }
  // Git applies the same checkout filters as the npm publication worktree, including CRLF on .cmd.
  return Object.fromEntries([...blobs].map(([name, oids]) => {
    const digests = [...oids].map((oid) => sha256(git(['cat-file', '--filters', '--path=' + name, oid])));
    return [name, [...new Set(digests)].sort()];
  }));
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(import.meta.dirname, '../..');
  const git = releaseGit(root);
  // Release publication checks out the tag at depth one. Fetch its history only at publication.
  if (git(['rev-parse', '--is-shallow-repository']).toString().trim() === 'true') {
    git(['fetch', '--quiet', '--unshallow', '--tags', 'origin']);
  }
  const file = path.join(root, 'manifest.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  const history = launcherHistory(root, manifest.desktopLaunchers);
  writeFileSync(file, JSON.stringify({ ...manifest, desktopLauncherHistory: history }, null, 2) + '\n');
}
