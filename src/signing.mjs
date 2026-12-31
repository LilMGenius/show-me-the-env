// The OpenPGP keys a profile signs commits with. A key is not a file: gpg holds the public half in
// a keyring database and each secret half as one file per keygrip under private-keys-v1.d. So a
// profile names its keys by fingerprint under signingKeys.keys and carries two things: the public
// keys and their owner trust, exported by gpg here (neither needs a passphrase), and the secret key
// files, copied as they are by a keyMaterial dirs entry under secrets/, which stay protected by the
// passphrase they had. A secret export would need that passphrase, and unanswered it writes a key
// missing its subkey and exits 0, so it is never used. load imports the public keys and owner trust
// once the key files are in place and then requires gpg to list every named secret key.
import path from 'node:path';
import { existsSync } from 'node:fs';
import { launchCommand, whichAll } from './adapters.mjs';
import { managedEnv } from './managed-command.mjs';
import { run } from './runtime.mjs';

export const PUBLIC = 'public-keys.asc';
export const TRUST = 'ownertrust.txt';

// gpg as git signs with it here: configured, the path a profile declares, when this machine has it, else
// git's gpg.program, else on Windows the one Git for Windows ships in its own folder, which its git puts
// ahead of PATH, else gpg on PATH. null when none of them is there.
export async function gpgProgram({ env, platform, configured = null }) {
  if (configured && existsSync(configured)) return configured;
  const [git] = await whichAll('git', { env, platform });
  if (git) {
    const ask = async (args) => {
      const l = await launchCommand(git, args, { env, platform });
      if (l.ambiguity) return '';
      const r = await run({ executable: l.executable, args: l.args, env, timeoutMs: 20_000 });
      return r.status === 'satisfied' ? r.stdout.text.trim() : '';
    };
    const named = await ask(['config', '--global', '--get', 'gpg.program']);
    const found = !named ? null : path.isAbsolute(named) ? existsSync(named) && named : (await whichAll(named, { env, platform }))[0];
    if (found) return found;
    // <Git>\mingw64\libexec\git-core, whatever folder or shim git was started from.
    let dir = platform === 'win32' ? await ask(['--exec-path']) : '';
    while (dir && dir !== path.dirname(dir)) {
      const own = path.join(dir, 'usr', 'bin', 'gpg.exe');
      if (existsSync(own)) return own;
      dir = path.dirname(dir);
    }
  }
  return (await whichAll('gpg', { env, platform }))[0] ?? null;
}
export const NO_GPG = "git's gpg.program names no gpg that is here, the git here ships none and none is on PATH";

const gpgRun = (gpg, args, env) => run({ executable: gpg, args: ['--batch', '--no-tty', ...args], env, timeoutMs: 60_000 });
const fingerprints = (text) => new Set(text.split(/\r?\n/).filter((l) => l.startsWith('fpr:')).map((l) => l.split(':')[9]));

// Which named secret keys gpg lists on this machine.
export async function heldKeys({ keys, env, platform, gpg }) {
  gpg ??= await gpgProgram({ env, platform });
  if (!gpg || !keys.length) return { gpg, held: [] };
  const seen = fingerprints((await gpgRun(gpg, ['--with-colons', '--list-secret-keys', ...keys], env)).stdout.text);
  return { gpg, held: keys.filter((k) => seen.has(k.toUpperCase())) };
}

// What save writes for the named keys: the armored public keys and the owner trust lines of those
// keys only. Throws when gpg is missing or does not hold one of them as a secret key, so a save
// never records a partial key set.
export async function exportSigning({ profile, env, platform }) {
  const keys = profile.signingKeys?.keys ?? [];
  if (!keys.length) return [];
  const { gpg, held } = await heldKeys({ keys, env, platform });
  if (!gpg) throw new Error('signingKeys names keys, but ' + NO_GPG);
  const missing = keys.filter((k) => !held.includes(k));
  if (missing.length) throw new Error('gpg holds no secret key for ' + missing.join(', '));
  const pub = await gpgRun(gpg, ['--armor', '--export', ...keys], env);
  if (pub.status !== 'satisfied' || !pub.stdout.text.includes('BEGIN PGP PUBLIC KEY BLOCK')) throw new Error('gpg --export failed: ' + pub.stderr.text.trim().slice(-200));
  const trust = await gpgRun(gpg, ['--export-ownertrust'], env);
  if (trust.status !== 'satisfied') throw new Error('gpg --export-ownertrust failed: ' + trust.stderr.text.trim().slice(-200));
  const wanted = new Set(keys.map((k) => k.toUpperCase()));
  const lines = trust.stdout.text.split(/\r?\n/).filter((l) => wanted.has(l.split(':')[0].toUpperCase())).sort();
  const dir = profile.signingKeys.repo;
  return [
    { repo: path.posix.join(dir, PUBLIC), bytes: Buffer.from(pub.stdout.text.replace(/\r\n/g, '\n')) },
    { repo: path.posix.join(dir, TRUST), bytes: Buffer.from(lines.map((l) => l + '\n').join('')) },
  ];
}

// The executor adapter that imports the public keys and owner trust from the data root and then
// requires gpg to list every key the action names as a secret key.
export function signingAdapter({ dataRoot, gpg, configuredGpg, ...ctx }) {
  const { env, platform } = ctx;
  return {
    async observe(keys) { return Object.fromEntries(keys.map((k) => [k, null])); },
    async apply(action) {
      // An installer of this load puts git and gpg on the PATH of a new terminal, not on this process's.
      gpg ??= await gpgProgram({ env: await managedEnv(ctx, {}, true), platform, configured: configuredGpg });
      if (!gpg) throw new Error((configuredGpg ? configuredGpg + ' is not on this machine, ' : '') + NO_GPG + ', so the signing keys cannot be imported');
      const dir = path.join(dataRoot, action.inputs.repo);
      const imported = await gpgRun(gpg, ['--import', path.join(dir, PUBLIC)], env);
      if (imported.status !== 'satisfied') throw new Error('gpg --import failed: ' + imported.stderr.text.trim().slice(-300));
      const trust = await gpgRun(gpg, ['--import-ownertrust', path.join(dir, TRUST)], env);
      if (trust.status !== 'satisfied') throw new Error('gpg --import-ownertrust failed: ' + trust.stderr.text.trim().slice(-300));
      const keys = String(action.inputs.keys).split(',');
      const { held } = await heldKeys({ keys, env, platform, gpg });
      const missing = keys.filter((k) => !held.includes(k));
      if (missing.length) throw new Error('imported the public keys, but gpg lists no secret key for ' + missing.join(', ') + '; the key files under ' + action.inputs.repo + ' did not land');
      return { status: 'changed', summary: 'imported ' + keys.length + ' signing key(s) into gpg', changedResources: action.resourceKeys, rollbackCapability: 'none' };
    },
  };
}

