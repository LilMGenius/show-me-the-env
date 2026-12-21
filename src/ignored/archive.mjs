import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { whichAll } from '../adapters.mjs';
import { dataRootOf, UsageError } from '../commands/context.mjs';
import { EXIT } from '../exit-codes.mjs';
import { checksum, contains, fileStreams, nodeAt, under } from '../machines/transfer/bundle.mjs';
import { remoteOf } from '../profiles/snapshot.mjs';
import { run } from '../runtime.mjs';

// Keep encrypted files outside the manifest the unattended text mirror consumes.
const attrs = '*.lfs.gpg filter=lfs diff=lfs merge=lfs -text\n*.gpg -text\n';
const MiB = 1024 * 1024;
const lfsLimit = 2_000_000_000; // GitHub Free and Pro document a 2 GB ceiling per LFS object.
const fail = message => { throw new UsageError(message, EXIT.failure); };
const digestOf = plan => createHash('sha256').update(JSON.stringify(plan)).digest('hex');

async function invoke(m, command, cwd, args, options = {}) {
  const [executable] = await whichAll(command, m);
  if (!executable) fail('Install ' + command + ' before using encrypted archives.');
  const result = await run({ executable, args, cwd, env: m.env, ...options });
  if (result.status !== 'satisfied') fail(command + ' failed. Check the key, file access and storage. Keep the source.');
  return result.stdout.text.trim();
}

async function privateProfile(dir, m) {
  const remote = await (m.remoteOf ?? remoteOf)(dir, m);
  if (remote.visibility !== 'private' || !remote.repository) fail('The archive needs a verified private GitHub profile.');
  const git = (...args) => invoke(m, 'git', dir, args);
  if (await git('rev-parse', '--show-prefix')) fail('Use the root of the private profile.');
  for (const flag of [[], ['--push']]) {
    const url = await git('remote', 'get-url', '--all', ...flag, 'origin');
    const repo = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(url)?.[1];
    if (repo?.toLowerCase() !== remote.repository.toLowerCase()) fail('The private profile must have one matching fetch and push origin.');
  }
  return remote.repository;
}

// Never give a decrypted file its final name before GPG and the caller's independent hash both pass.
async function transform(m, source, target, recipient, expected, external) {
  const dir = fs.mkdtempSync(path.join(path.dirname(target), '.archive-'));
  const stage = path.join(dir, 'payload');
  try {
    const fd = fs.openSync(stage, 'wx', 0o600);
    let writeError;
    try {
      const args = ['--no-options', '--batch', '--no-tty', '--pinentry-mode', 'error', '--output', '-'];
      if (recipient) args.push('--no-encrypt-to', '--no-auto-key-locate', '--recipient', recipient, '--encrypt');
      else args.push('--decrypt');
      await invoke(m, 'gpg', path.dirname(source), [...args, '--', './' + path.basename(source)], {
        // Allow the same operation window as profile publication for a large file.
        timeoutMs: 300_000,
        maxOutputBytes: 0,
        onData(chunk, stream) {
          if (stream !== 'stdout' || writeError) return;
          try { fs.writeFileSync(fd, chunk); } catch (error) { writeError = error; }
        },
      });
    } finally { fs.closeSync(fd); }
    if (writeError) throw writeError;
    if (checksum(source) !== expected.digest) fail('The source changed during the archive operation.');
    const sha = checksum(stage);
    if (!recipient && sha !== expected.sha) fail('Restored content does not match the expected hash.');
    if (recipient && !external && fs.statSync(stage).size > lfsLimit) fail('Encrypted file exceeds the portable Git LFS limit. Choose --external.');
    fs.linkSync(stage, target);
    return sha;
  } finally {
    fs.rmSync(stage, { force: true });
    fs.rmdirSync(dir);
  }
}

export async function archive(values, m) {
  const { archive: id, file, recipient, restore, sha, external } = values;
  if (external !== undefined && values['data-root'] !== undefined) throw new UsageError('Choose either --external or --data-root, never both.');
  const allowed = ['archive', 'root', 'file', 'data-root', 'approve', 'json', 'restore', 'external', ...(restore ? ['sha'] : ['recipient', 'lfs'])];
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id) || values.root?.length !== 1 || !file
    || Object.keys(values).some(key => !allowed.includes(key)) || (values.lfs && external) || external === ''
    || (restore ? !/^[a-f0-9]{64}$/.test(sha) : !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(recipient))) {
    throw new UsageError('Use ignored --archive <lowercase id> --root <repo> --file <relative path> with --recipient <full fingerprint> [--lfs] or --restore --sha <original SHA-256>. Use --external <directory> instead of LFS.');
  }
  const root = fs.realpathSync(values.root[0]);
  const local = under(root, file);
  if (await invoke(m, 'git', root, ['rev-parse', '--show-prefix'])) fail('Use the repository root.');
  if (await invoke(m, 'git', root, ['--literal-pathspecs', 'ls-files', '--', file])) fail('Choose an ignored file.');
  try { await invoke(m, 'git', root, ['check-ignore', '-q', '--', file]); }
  catch { fail('Git could not confirm that this file is ignored.'); }
  const base = external ? fs.realpathSync(external) : dataRootOf(values, m.env);
  if (!fs.statSync(base).isDirectory() || contains(base, local)) fail('Choose a separate storage directory.');
  if (external) {
    for (let dir = base; ; dir = path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, '.git'))) fail('Choose an external directory outside any checkout.');
      if (dir === path.dirname(dir)) break;
    }
  }
  const origin = external ? null : await privateProfile(base, m);
  const prefix = external ? '' : 'archives/';
  const plain = under(base, prefix + id + '.gpg');
  const large = under(base, prefix + id + '.lfs.gpg');
  const existing = [plain, large].filter(p => nodeAt(p));
  if (restore ? existing.length !== 1 || nodeAt(local) : existing.length) fail('Archive or destination already exists, is ambiguous or is missing.');
  const input = restore ? existing[0] : local;
  const st = nodeAt(input);
  if (!st?.isFile()) fail('Select one regular file.');
  const streams = fileStreams(false);
  try { if (await streams.read(input) !== null) fail('Named streams require a separate backup.'); }
  finally { streams.close(); }
  // Switch at GitHub's large-file warning, before encryption adds overhead.
  const lfs = restore ? input === large : !external && (values.lfs || st.size >= 50 * MiB);
  if (!restore && !external && st.size >= lfsLimit) fail('Choose --external for files at or above 2 GB.');
  const target = restore ? local : lfs ? large : plain;
  const rule = external ? null : under(base, 'archives/.gitattributes');
  if (lfs && !restore) {
    await invoke(m, 'git', base, ['lfs', 'version']);
    if (await invoke(m, 'git', base, ['config', '--bool', '--get', 'filter.lfs.required']) !== 'true') fail('Set up Git LFS in the private profile.');
    if (nodeAt(rule) && fs.readFileSync(rule, 'utf8').replaceAll('\r\n', '\n') !== attrs) fail('Review conflicting archive attributes before continuing.');
  }
  const digest = checksum(input);
  const plan = { origin, input, target, bytes: st.size, inputSha256: digest, recipient, sha, lfs, external: Boolean(external), restore: Boolean(restore) };
  const approval = digestOf(plan);
  if (values.approve !== approval) {
    return { status: 'needs-consent', exitCode: EXIT.userAction, preview: { ...plan, digest: approval },
      lines: [(restore ? 'Decrypt ' : 'Encrypt ') + input + ' to ' + target + ' (' + st.size + ' bytes)' + (recipient ? ' for ' + recipient : ''),
        'Input SHA-256 ' + digest, 'Review the paths and repeat with --approve ' + approval] };
  }
  if (restore) under(root, file, true);
  else under(base, prefix + path.basename(target), true);
  if (lfs && !restore && !nodeAt(rule)) fs.writeFileSync(rule, attrs, { flag: 'wx' });
  const result = await transform(m, input, target, recipient, { digest, sha }, external);
  const sha256 = restore ? result : digest;
  return { status: 'changed', exitCode: EXIT.ok, sha256, ciphertextSha256: restore ? digest : result, lfs,
    written: [target, ...(lfs && !restore ? [rule] : [])],
    lines: [restore ? 'Restored and verified ' + target : 'Encrypted locally at ' + target + '. Publication and remote verification are still required.', 'Original SHA-256 ' + sha256] };
}
