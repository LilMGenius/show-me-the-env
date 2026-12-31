// The go-installed tool list, read from the binaries themselves.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { runManagedCommand } from './managed-command.mjs';

// The folder go install writes into: GOBIN, else the bin folder of GOPATH's first entry. go env prints one value per
// line and an empty line for one that is unset.
async function goBin(ctx) {
  const r = await runManagedCommand(ctx, ['go', 'env', 'GOBIN', 'GOPATH'], { fresh: true, timeoutMs: 60_000 });
  if (r.missing) return { ok: false, missing: true, reason: 'go is not on PATH' };
  if (r.status !== 'satisfied') return { ok: false, reason: r.reason };
  const [gobin = '', gopath = ''] = String(r.text).split(/\r?\n/).map((l) => l.trim());
  const first = gopath.split(ctx.platform === 'win32' ? ';' : ':').find(Boolean);
  const dir = gobin || (first ? path.join(first, 'bin') : '');
  return dir ? { ok: true, dir } : { ok: false, reason: 'go env names neither GOBIN nor GOPATH' };
}

// Every binary in that folder, as '<package path>@<module version>', which go install takes back. It reads everything
// installed, as uv tool list does for uv, and not only declared items: go install writes only into this folder and go
// version -m reports only the Go binaries in it, so the folder is this machine's inventory of go-installed tools and a
// save keeps it as it keeps every package list. The package path is the main package's (path), since a module's own
// path names a folder with no command in it when the command sits below it (golangci-lint's is .../cmd/golangci-lint);
// the version is its module's (mod). A binary built from a local checkout reports (devel), a version go install cannot
// fetch, and is left out with a note.
async function readGoTools(ctx) {
  const bin = await goBin(ctx);
  if (!bin.ok) return bin;
  if (!existsSync(bin.dir)) return { ok: true, have: [] };
  const r = await runManagedCommand(ctx, ['go', 'version', '-m', bin.dir], { fresh: true, timeoutMs: 120_000 });
  if (r.status !== 'satisfied') return { ok: false, reason: r.reason };
  const have = [];
  const notes = [];
  for (const block of String(r.text).split(/\r?\n(?=\S)/)) {
    const file = /^(.*): go\S+/.exec(block)?.[1];
    const pkg = /^\tpath\t(\S+)/m.exec(block)?.[1];
    const version = /^\tmod\t\S+\t(\S+)/m.exec(block)?.[1];
    if (!file || !pkg) continue;
    if (!version || version === '(devel)') notes.push(path.basename(file) + ' is left out: it was built from a local checkout (' + pkg + ' at ' + (version ?? 'no version') + '), which go install cannot fetch');
    else have.push(pkg + '@' + version);
  }
  return { ok: true, have, notes };
}

// '<package path>@<module version>' (readGoTools), installed at that version, so one at another version is reinstalled.
export const goTools = { exe: 'go', read: readGoTools, install: (p) => ['go', 'install', p] };
