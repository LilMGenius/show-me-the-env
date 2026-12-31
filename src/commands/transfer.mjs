import path from 'node:path';
import { EXIT } from '../exit-codes.mjs';
import { TransferError } from '../machines/transfer/bundle.mjs';
import { pack, planPack } from '../machines/transfer/pack.mjs';
import { checkBundle } from '../machines/transfer/restore.mjs';
import { desktopFolder } from '../platform/desktop.mjs';
import { UsageError } from './context.mjs';
import { transferBulk } from './transfer-bulk.mjs';
import { transferUsage, transferVerbs } from './transfer-usage.mjs';

const byReason = (counts, verb) => Object.entries(counts ?? {}).map(([reason, count]) => count + ' ' + verb + ': ' + reason);

export async function transfer(values, m, [verb, folder, ...extra]) {
  const { home, env } = m;
  const bulk = verb === 'copy' || verb === 'move';
  const command = Object.hasOwn(transferVerbs, verb) ? transferVerbs[verb] : undefined;
  if (!folder || extra.length || !command
    || Object.keys(values).some(k => k !== 'json' && !command.options.includes(k))
    || (command.requiresOut && !values.out)) {
    throw new UsageError('Usage:\n' + transferUsage.join('\n'));
  }
  const physicalDesktop = command.requiresOut && process.platform === 'win32' ? path.resolve(home, 'Desktop') : undefined;
  let result;
  try {
    if (bulk) return await transferBulk(verb, values, m, folder);
    if (verb === 'plan') {
      const plan = planPack(home, folder, values.root, { env });
      const lines = [
        'plan: ' + plan.files + ' candidate files, ' + plan.bytes + ' main-stream bytes, ' + plan.excluded + ' excluded before reading contents',
        'Destination: ' + plan.folder + ' (' + plan.availableBytes + ' bytes available; largest candidate ' + plan.largestFileBytes + ' bytes)',
        ...byReason(plan.excludedByReason, 'excluded'),
      ];
      if (plan.repositories || plan.linkedWorktrees) lines.push(plan.repositories + ' Git directories and ' + plan.linkedWorktrees + ' Git pointer files excluded. Preserve repository history separately from checked-out files.');
      if (plan.bytes > plan.availableBytes) lines.push('The estimate exceeds available space. Review the selection or choose another drive before packing.');
      lines.push('Metadata only. No file contents were read and no bundle was written.');
      return { status: 'planned', exitCode: EXIT.ok, ...plan, lines };
    }
    result = verb === 'pack' || verb === 'pack-sessions'
      ? await pack(home, folder, values.root, { sessions: verb === 'pack-sessions', env }) : await checkBundle({
        folder, out: values.out, approve: values.approve, retire: verb === 'retire', physicalDesktop, home, env,
        resolveDesktop: physicalDesktop ? () => desktopFolder({ home, platform: process.platform, env }) : undefined,
      });
  } catch (e) {
    if (e instanceof TransferError) throw new UsageError(e.message, e.exitCode);
    if (bulk) throw new UsageError('The ' + verb + ' stopped: ' + e.message, EXIT.failure);
    throw new UsageError('Offline transfer failed. Check the source and inventory (' + (e.code ?? 'integrity check') + ').', EXIT.failure);
  }
  const review = (verb === 'restore' && result.missing > 0) || (verb === 'retire' && result.remaining > 0);
  const lines = [
    verb + ': ' + result.files + ' files, ' + result.bytes + ' bytes, ' + result.excluded + ' excluded',
    ...byReason(result.excludedByReason, 'excluded'),
    ...byReason(result.leftOutByReason, 'left in the bundle'),
    'Inventory SHA-256 ' + result.digest,
  ];
  if (result.streamVerification === 'unverified') {
    lines.push('Legacy inventory. Main file contents checked. Original file streams remain unverified. Keep this transfer.');
    if (verb === 'verify') return { status: 'unverified', exitCode: EXIT.userAction, ...result, lines };
  }
  if (verb === 'restore') lines.push(result.same + ' unchanged (' + result.sameBytes + ' bytes), '
    + result.missing + ' missing (' + result.missingBytes + ' bytes), ' + result.copied + ' restored (' + result.copiedBytes + ' bytes)');
  if (result.restoredDesktop) {
    lines.push('Windows Desktop destination: ' + result.restoredDesktop);
  }
  if (verb === 'retire') lines.push(result.remaining + ' bundle files ready to remove, ' + result.removed + ' removed. The inventory and any unlisted files stay in place.');
  if (review) lines.push('Review the destination, then repeat with --approve ' + result.approval);
  return { status: review ? 'needs-approval' : verb === 'pack' || verb === 'pack-sessions' || result.copied || result.removed ? 'changed' : 'satisfied',
    exitCode: review ? EXIT.userAction : EXIT.ok, ...result, lines };
}
