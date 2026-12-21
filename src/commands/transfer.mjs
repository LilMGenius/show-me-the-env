import path from 'node:path';
import { EXIT } from '../exit-codes.mjs';
import { TransferError } from '../machines/transfer/bundle.mjs';
import { pack } from '../machines/transfer/pack.mjs';
import { checkBundle } from '../machines/transfer/restore.mjs';
import { desktopFolder } from '../platform/desktop.mjs';
import { UsageError } from './context.mjs';

export async function transfer(values, home, [verb, folder, ...extra]) {
  const options = { pack: ['root'], 'pack-sessions': ['root'], verify: [], restore: ['out', 'approve'], retire: ['out', 'approve'] };
  if (!folder || extra.length || !Object.hasOwn(options, verb)
    || Object.keys(values).some(k => k !== 'json' && !options[verb].includes(k))
    || (['restore', 'retire'].includes(verb) && !values.out)) {
    throw new UsageError('Use machine transfer pack <folder> --root <relative folder>, pack-sessions <folder> --root <codex|claude>, verify <folder>, or restore/retire <folder> --out <destination> [--approve <digest>].');
  }
  const physicalDesktop = verb === 'restore' && process.platform === 'win32' ? path.resolve(home, 'Desktop') : undefined;
  let result;
  try {
    result = verb === 'pack' || verb === 'pack-sessions'
      ? await pack(home, folder, values.root, verb === 'pack-sessions') : await checkBundle({ folder, out: values.out, approve: values.approve, retire: verb === 'retire', physicalDesktop });
  } catch (e) {
    if (e instanceof TransferError) throw new UsageError(e.message, e.exitCode);
    throw new UsageError('Offline transfer failed. Check the source and inventory (' + (e.code ?? 'integrity check') + ').', EXIT.failure);
  }
  const review = (verb === 'restore' && result.missing > 0) || (verb === 'retire' && result.remaining > 0);
  const lines = [
    verb + ': ' + result.files + ' files, ' + result.bytes + ' bytes, ' + result.excluded + ' excluded',
    'Inventory SHA-256 ' + result.digest,
  ];
  if (result.streamVerification === 'unverified') {
    lines.push('Legacy inventory. Main file contents checked. Original file streams remain unverified. Keep this transfer.');
    if (verb === 'verify') return { status: 'unverified', exitCode: EXIT.userAction, ...result, lines };
  }
  if (verb === 'restore') lines.push(result.same + ' unchanged, ' + result.missing + ' missing, ' + result.copied + ' restored');
  if (result.restoredDesktop) {
    try {
      const shown = await desktopFolder({ home, platform: process.platform, env: process.env });
      if (shown && path.relative(result.restoredDesktop, shown)) {
        result.windowsDesktop = shown;
        lines.push('The inventory restores files into ' + result.restoredDesktop + '. Windows shows your Desktop at ' + shown + '.');
      }
    } catch {
      lines.push('Could not read the Desktop folder Windows displays. Review the restore path ' + result.restoredDesktop + '.');
    }
  }
  if (verb === 'retire') lines.push(result.remaining + ' bundle files ready to remove, ' + result.removed + ' removed. The inventory and any unlisted files stay in place.');
  if (review) lines.push('Review the destination, then repeat with --approve ' + result.approval);
  return { status: review ? 'needs-approval' : verb === 'pack' || verb === 'pack-sessions' || result.copied || result.removed ? 'changed' : 'satisfied',
    exitCode: review ? EXIT.userAction : EXIT.ok, ...result, lines };
}
