// The one secret agenv can try: the passphrase of the OpenPGP key git signs commits with. Trying it opens the key in gpg-agent, which is
// also what a sign-in needs, so verifying and unlocking are the same step.
import path from 'node:path';
import { whichAll } from '../adapters.mjs';
import { signingCapability } from '../diagnostics.mjs';
import { ensureAgent, signingHome } from '../hooks/signing-agent.mjs';
import { run } from '../runtime.mjs';
import { gpgProgram } from '../signing.mjs';

export const SIGNING_KEY = 'signing-key';

export class SigningKeyError extends Error {}

const signs = (ctx, git, gpg) => signingCapability({ git, gpg, env: ctx.env });

// The key and the gpg git signs with, and whether it signs now without a passphrase. Throws when git signs nothing with gpg here.
export async function signer(ctx) {
  const [git] = await whichAll('git', ctx);
  if (!git) throw new SigningKeyError('git is not on PATH, so there is no signing key to open');
  // The first gpg call starts an agent inside the calling session, which takes the passphrase with it when that session ends.
  const home = signingHome(ctx.env);
  if (home) await ensureAgent(home);
  const gpg = await gpgProgram(ctx);
  const state = await signs(ctx, git, gpg);
  if (state.status === 'not-required') throw new SigningKeyError('git is not set to sign commits (commit.gpgsign is not true), so there is no signing key to open');
  if (!state.key || !gpg) throw new SigningKeyError('the signing key cannot be opened: ' + state.reason);
  return { git, gpg, key: state.key, open: state.status === 'available' };
}

// Tries value (a Buffer) as the passphrase and leaves the key open in gpg-agent. held is whether the agent kept it.
export async function openKey(ctx, { git, gpg, key }, value) {
  if (/[\r\n\0]/.test(value.toString('utf8'))) return { ok: false, reason: 'gpg takes one line without a null byte as the passphrase' };
  // An agent that already holds the key signs whatever passphrase it is handed (measured 2026-12-30 with gpg 2.4.9: exit 0 for a wrong
  // one), so the passphrase is first checked by the one command that asks the agent to ignore what it holds.
  for (const args of [['--dry-run', '--passwd', key], ['--local-user', key, '--detach-sign', '--armor', '--output', '-', gpg]]) {
    const r = await (ctx.exec ?? run)({ executable: gpg, args: ['--batch', '--no-tty', '--pinentry-mode', 'loopback', '--passphrase-fd', '0', ...args], env: { ...ctx.env, LC_ALL: 'C' }, input: Buffer.concat([value, Buffer.from('\n')]), timeoutMs: 60_000 });
    if (r.status === 'satisfied') continue;
    // A retry puts the reason in the next window's arguments. Even part of the input in a diagnostic must stay out.
    if (/bad passphrase/i.test(r.stderr.text)) return { ok: false, wrong: true, reason: 'gpg refused the passphrase' };
    if (r.timedOut) return { ok: false, reason: 'gpg did not answer in time' };
    return { ok: false, reason: r.exit === null ? 'gpg could not start' : 'gpg failed to ' + (args[0] === '--dry-run' ? 'check the passphrase' : 'sign') + ' (exit ' + r.exit + ')' };
  }
  return { ok: true, held: (await signs(ctx, git, gpg)).status === 'available' };
}

// How long gpg-agent holds a passphrase, in seconds: idle after its last use, most from when it was given. Null when gpgconf does not say.
export async function heldFor(ctx, gpg) {
  const r = await run({ executable: path.join(path.dirname(gpg), 'gpgconf' + path.extname(gpg)), args: ['--list-options', 'gpg-agent'], env: ctx.env, timeoutMs: 30_000 });
  // name:flags:level:description:type:alternate type:argument:default:argument default:value
  const seconds = (name) => { const f = r.stdout.text.split(/\r?\n/).find((l) => l.startsWith(name + ':'))?.split(':'); return f ? Number(f[9] || f[7]) : NaN; };
  const [idle, most] = [seconds('default-cache-ttl'), seconds('max-cache-ttl')];
  return idle > 0 && most > 0 ? { idle, most } : null;
}
