// Where a value a person typed is kept: the store each system locks to the signed-in account. Windows seals it with DPAPI (CurrentUser) and
// the sealed text lies in the record itself; macOS holds it in the login keychain and Linux in the Secret Service, under one service name.
// A machine without its store keeps nothing: there is no file to fall back to, and the error says what is missing.
// The value reaches each program on standard input and comes back on the pipe agenv holds, as base64 so its bytes survive every program.
// How others do it, read 2026-12-30: Git Credential Manager (MIT) keeps DPAPI files because the Windows Credential Manager refuses a network
// session, and names a plaintext store "not secure"; the keyring library gh uses, zalando/go-keyring (MIT), hands macOS its value through
// security -i, never as an argument, and refuses a line longer than that program reads whole.
import path from 'node:path';
import { whichAll } from '../adapters.mjs';
import { run } from '../runtime.mjs';

export class VaultError extends Error {}

const SERVICE = 'show-me-the-env';
const SECURITY = '/usr/bin/security';
// security -i splits a longer line, which can hide a failed add (go-keyring's maxSecurityLineLen).
const SECURITY_LINE = 4095;
// A store that asks to be unlocked waits on a window; gh gives its keyring the same minute.
const TIMEOUT_MS = 60_000;

const start = (ctx, options) => (ctx.exec ?? run)({ env: ctx.env, timeoutMs: TIMEOUT_MS, ...options });
// A store can echo its input on failure, even encoded or cut off. Only return known diagnoses.
function reason(r) {
  if (r.timedOut) return 'the store did not answer in time';
  if (/Cannot autolaunch D-Bus/.test(r.stderr.text)) return 'Cannot autolaunch D-Bus without a desktop session';
  if (/User interaction is not allowed/.test(r.stderr.text)) return 'User interaction is not allowed. Unlock the login keychain first';
  if (/locked/i.test(r.stderr.text)) return 'unlock the account keyring first';
  return r.exit === null ? 'could not start the store program' : 'exit ' + r.exit;
}

// verb is Protect or Unprotect. The name goes in as DPAPI's entropy, so a record opened under another name does not open.
const dpapiScript = (verb) => [
  "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'",
  'Add-Type -AssemblyName System.Security',
  '$name, $data = [Console]::In.ReadToEnd().Trim() -split "`n" | ForEach-Object { ,[Convert]::FromBase64String($_) }',
  "try { $out = [Security.Cryptography.ProtectedData]::" + verb + "($data, $name, 'CurrentUser') } catch { [Console]::Error.Write($_.Exception.InnerException.Message); exit 1 }",
  '[Console]::Out.Write([Convert]::ToBase64String($out))',
].join('\n');

async function dpapi(ctx, verb, name, base64) {
  const powershell = path.join(ctx.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const r = await start(ctx, { executable: powershell, args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(dpapiScript(verb), 'utf16le').toString('base64')], input: Buffer.from(name).toString('base64') + '\n' + base64 });
  if (r.status !== 'satisfied') throw new VaultError('Windows data protection refused: ' + reason(r));
  return r.stdout.text;
}

const windows = {
  label: 'Windows data protection',
  ready: async () => {},
  put: async (ctx, name, base64) => ({ sealed: await dpapi(ctx, 'Protect', name, base64) }),
  get: (ctx, record) => dpapi(ctx, 'Unprotect', record.name, record.sealed),
  drop: async () => {},
};

const keychain = {
  label: 'the macOS keychain',
  ready: async () => {},
  // Every word here is a plain name or base64, so none needs quoting.
  put: async (ctx, name, base64) => {
    const line = 'add-generic-password -U -s ' + SERVICE + ' -a ' + name + ' -w ' + base64 + '\n';
    if (line.length > SECURITY_LINE) throw new VaultError('the value is too long for the macOS keychain command');
    const r = await start(ctx, { executable: SECURITY, args: ['-i'], input: line });
    if (r.status !== 'satisfied') throw new VaultError('the macOS keychain refused: ' + reason(r));
    return {};
  },
  get: async (ctx, record) => {
    const r = await start(ctx, { executable: SECURITY, args: ['find-generic-password', '-s', SERVICE, '-a', record.name, '-w'] });
    if (r.status !== 'satisfied') throw new VaultError('the macOS keychain did not open it: ' + reason(r));
    return r.stdout.text.trim();
  },
  drop: async (ctx, name) => {
    const r = await start(ctx, { executable: SECURITY, args: ['delete-generic-password', '-s', SERVICE, '-a', name] });
    if (r.status !== 'satisfied' && !/could not be found/.test(r.stderr.text)) throw new VaultError('the macOS keychain did not delete it: ' + reason(r));
  },
};

async function secretTool(ctx, args, input) {
  const [executable] = await (ctx.which ?? whichAll)('secret-tool', ctx);
  if (!executable) throw new VaultError('secret-tool is not on PATH, so there is no Secret Service to keep it in; install it (Debian and Ubuntu: libsecret-tools) beside a keyring such as gnome-keyring');
  return start(ctx, { executable, args, input });
}

const secretService = {
  label: 'the Secret Service',
  // A lookup that finds nothing says nothing; one that reaches no keyring names why, before a person is asked to type.
  ready: async (ctx, name) => {
    const r = await secretTool(ctx, ['lookup', 'service', SERVICE, 'name', name]);
    if (r.status !== 'satisfied' && (r.error || r.stderr.text.trim())) throw new VaultError('the Secret Service does not answer: ' + reason(r));
  },
  put: async (ctx, name, base64) => {
    const r = await secretTool(ctx, ['store', '--label=' + SERVICE + ' ' + name, 'service', SERVICE, 'name', name], base64);
    if (r.status !== 'satisfied') throw new VaultError('the Secret Service refused: ' + reason(r));
    return {};
  },
  get: async (ctx, record) => {
    const r = await secretTool(ctx, ['lookup', 'service', SERVICE, 'name', record.name]);
    if (r.status !== 'satisfied') throw new VaultError('the Secret Service did not open it: ' + reason(r));
    return r.stdout.text.trim();
  },
  drop: async (ctx, name) => {
    const r = await secretTool(ctx, ['clear', 'service', SERVICE, 'name', name]);
    if (r.status !== 'satisfied' && (r.error || r.stderr.text.trim())) throw new VaultError('the Secret Service did not delete it: ' + reason(r));
  },
};

export function vaultFor(platform) {
  const vault = { win32: windows, darwin: keychain, linux: secretService }[platform];
  if (!vault) throw new VaultError('agenv knows no account-locked store on ' + platform);
  return vault;
}
