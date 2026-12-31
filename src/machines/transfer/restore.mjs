import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { EXIT } from '../../exit-codes.mjs';
import { rebuildable, rebuildableBelow } from '../../rebuildable.mjs';
import { TransferError, checksum, contains, fileStreams, localFolder, nodeAt, openBundle, place, under, verifiedRecords } from './bundle.mjs';

export async function checkBundle({ folder, out, approve, retire = false, physicalDesktop, resolveDesktop, home, env }) {
  const dir = localFolder(folder);
  const target = out && localFolder(out);
  if (target && (contains(dir, target) || contains(target, dir))) throw new TransferError('Restore outside the transfer folder.');
  const bundle = openBundle(dir);
  if (retire && bundle.legacy) throw new TransferError('Keep this transfer. Its inventory cannot verify the original file streams for retirement.');
  const streams = fileStreams(bundle.receipt.kind === 'sessions');
  try {
    // Read against the payload, which holds the manifests that prove a build folder.
    const again = rebuildableBelow(bundle.data, rebuildable({ home, env }));
    return await inspect(bundle, streams, { dir, target, approve, retire, physicalDesktop, resolveDesktop, again });
  } finally { streams.close(); }
}

async function inspect(bundle, streams, { dir, target, approve, retire, physicalDesktop, resolveDesktop, again }) {
  const { receipt, data } = bundle;
  const sessions = receipt.kind === 'sessions';
  if (retire && sessions) throw new TransferError('Keep session bundles until the destination app and its history have been verified.');
  const { files, bytes, excluded, digest } = receipt;
  const result = { ...(sessions ? { kind: receipt.kind } : {}), files, bytes, same: 0, missing: 0, copied: 0, conflicts: 0, excluded, digest };
  if (target) result.leftOutByReason = {};
  if (target && !retire) Object.assign(result, { sameBytes: 0, missingBytes: 0, copiedBytes: 0 });
  if (bundle.legacy) result.streamVerification = 'unverified';
  const pending = [];
  const destinations = new Set();
  const desktopName = physicalDesktop && path.basename(physicalDesktop);
  const restoreToHome = target && physicalDesktop && !path.relative(target, path.dirname(physicalDesktop));
  let shownDesktop;
  const desktopRow = rel => rel.split('/', 1)[0].toLowerCase() === desktopName?.toLowerCase();
  const destination = (rel, create = false) => {
    if (!shownDesktop || !desktopRow(rel)) return under(target, rel, create);
    const tail = rel.split('/').slice(1).join('/');
    // Recheck the known folder before applying an approved write or deletion.
    if (create || retire) localFolder(shownDesktop, false, { knownDesktop: true });
    return tail ? under(shownDesktop, tail, create) : shownDesktop;
  };
  let firstConflict;
  for await (const { row, payloadPresent } of verifiedRecords(bundle, { allowMissingPayload: retire, streams })) {
    if (!target) continue;
    const { rel, sha, size, directory } = row;
    // An earlier version packed folders this one leaves out. They stay in the bundle.
    const reason = sessions ? null : again(rel, directory === true);
    if (reason) {
      result.leftOutByReason[reason] = (result.leftOutByReason[reason] ?? 0) + 1;
      continue;
    }
    if (!shownDesktop && !sessions && restoreToHome && resolveDesktop && desktopRow(rel)) {
      const shown = await resolveDesktop();
      if (!shown || !path.isAbsolute(shown)) throw new TransferError('Windows did not return a local Desktop folder.');
      shownDesktop = localFolder(shown, false, { knownDesktop: true });
      if (contains(dir, shownDesktop) || contains(shownDesktop, dir) || contains(shownDesktop, target)) {
        throw new TransferError('The Windows Desktop overlaps the transfer or destination root.');
      }
      result.restoredDesktop = shownDesktop;
    }
    const dest = destination(rel);
    if (!shownDesktop && physicalDesktop && !retire && !sessions && contains(physicalDesktop, dest)) result.restoredDesktop = physicalDesktop;
    const key = process.platform === 'win32' ? dest.toLowerCase() : dest;
    if (destinations.has(key)) throw new TransferError('Two recorded paths resolve to the same destination.', EXIT.conflict);
    destinations.add(key);
    const current = nodeAt(dest);
    const matches = directory ? current?.isDirectory() : current?.isFile() && current.size === size && checksum(dest) === sha
      && (sessions || await streams.read(dest) === row.zoneSha);
    if (retire) {
      if (!matches) result.conflicts++;
      else if (!directory && payloadPresent) pending.push(row);
      else result.same++;
    } else if (!current) {
      pending.push(row);
      result.missingBytes += size ?? 0;
    } else if (matches) {
      result.same++;
      result.sameBytes += size ?? 0;
    } else {
      result.conflicts++;
      firstConflict ??= rel;
    }
  }
  if (!target) return result;
  const redirected = shownDesktop && path.relative(physicalDesktop, shownDesktop) ? [shownDesktop] : [];
  if (retire) {
    if (result.conflicts) throw new TransferError('The destination has missing or different paths, contents or file streams. No transfer files were removed.', EXIT.conflict);
    result.remaining = pending.length;
    result.removed = 0;
    const review = createHash('sha256').update(JSON.stringify(['retire', receipt.digest, dir, target, ...redirected]));
    for (const row of pending) review.update(JSON.stringify(row.rel) + '\n');
    result.approval = review.digest('hex');
    if (approve === undefined) return result;
    if (approve !== result.approval) throw new TransferError('Retirement preview changed. Review the destination again.', EXIT.conflict);
    for (const { rel, sha, zoneSha } of pending) {
      const src = under(data, rel);
      const dest = destination(rel);
      if (await streams.read(src) !== zoneSha || await streams.read(dest) !== zoneSha || checksum(src) !== sha || checksum(dest) !== sha) {
        throw new TransferError('File changed during retirement. Preview again to resume.', EXIT.conflict);
      }
      fs.unlinkSync(src);
      result.removed++;
      result.remaining--;
    }
    return result;
  }
  result.missing = pending.length;
  const review = createHash('sha256').update(JSON.stringify([receipt.digest, target, ...redirected]));
  for (const row of pending) review.update(JSON.stringify(bundle.legacy ? [row.rel, row.zoneSha] : row.rel) + '\n');
  result.approval = review.digest('hex');
  if (result.conflicts) throw new TransferError('Destination paths, contents or file streams conflict (' + result.conflicts
    + '; first: ' + firstConflict + '). Keep the live files and compare the conflicting paths separately. Nothing was restored.', EXIT.conflict);
  if (approve === undefined) return result;
  if (approve !== result.approval) throw new TransferError('Restore preview changed. Review the destination again.', EXIT.conflict);
  // Use only the paths and hashes checked above, even if the inventory is replaced.
  for (const row of pending) {
    const dest = destination(row.rel, true);
    if (nodeAt(dest)) throw new TransferError('Destination changed during restore.', EXIT.conflict);
    if (row.directory) fs.mkdirSync(dest, { mode: 0o700 });
    else await place(under(data, row.rel), dest, row, streams);
    result.copied++;
    result.copiedBytes += row.size ?? 0;
    result.missing--;
    result.missingBytes -= row.size ?? 0;
  }
  return result;
}
