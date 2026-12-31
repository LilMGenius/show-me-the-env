// The secrets kept on this machine, by name. One record per secret under <state root>/secrets says its name and when it was saved, and on
// Windows holds the sealed text; the value itself is only in the account's own store (vault.mjs). A record opens on no other computer, so
// none travels in a profile: save writes the names alone (src/list-sealed-secrets.mjs) and refuses the files.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sha256 } from '../canonical.mjs';
import { vaultFor, VaultError } from './vault.mjs';

// The characters of a name a person's own register of sign-ins uses (<site>:<account>), none of which a command line has to quote.
export const NAME = /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/;
export const validName = (name) => NAME.test(name);

export const secretsFolder = (stateRoot) => path.join(stateRoot, 'secrets');
// Named by digest, since two names may differ only in letter case or hold a character a file name cannot.
const fileFor = (ctx, name) => path.join(secretsFolder(ctx.stateRoot), sha256(name) + '.json');

export function records(stateRoot) {
  const folder = secretsFolder(stateRoot);
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(path.join(folder, f), 'utf8'))).sort((a, b) => a.name.localeCompare(b.name));
}

export const recordOf = (ctx, name) => (existsSync(fileFor(ctx, name)) ? JSON.parse(readFileSync(fileFor(ctx, name), 'utf8')) : null);

// value is a Buffer. It counts as kept only once the store gives the same bytes back.
export async function keep(ctx, name, value) {
  const vault = vaultFor(ctx.platform);
  const base64 = value.toString('base64');
  const record = { name, savedAt: new Date().toISOString(), ...(await vault.put(ctx, name, base64)) };
  if ((await vault.get(ctx, record)) !== base64) throw new VaultError(vault.label + ' did not give back what was put in, so nothing counts as saved');
  const file = fileFor(ctx, name);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file + '.new', JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  renameSync(file + '.new', file);
  return record;
}

export async function open(ctx, record) {
  return Buffer.from(await vaultFor(ctx.platform).get(ctx, record), 'base64');
}

export async function forget(ctx, name) {
  await vaultFor(ctx.platform).drop(ctx, name);
  rmSync(fileFor(ctx, name), { force: true });
}
