// agenv machine transfer copy and move: the words around src/machines/transfer/bulk.mjs. The preview shows what goes, what stays and
// why; --approve <digest> runs exactly that, and a run that left anything behind says so in its status and exit code.
import path from 'node:path';
import { EXIT } from '../exit-codes.mjs';
import { TransferError } from '../machines/transfer/bundle.mjs';
import { planBulk, runBulk } from '../machines/transfer/bulk.mjs';
import { findRclone } from '../machines/transfer/contents.mjs';
import { onlineOnlyFiles } from '../platform/online-only.mjs';
import { rebuildable } from '../rebuildable.mjs';
import { run } from '../runtime.mjs';

// As many lines as agenv ignored shows of a long plan; --json carries every entry.
const SHOWN = 40;
const listed = (title, entries) => (entries.length ? [title, ...entries.slice(0, SHOWN).map((line) => '  ' + line), ...(entries.length > SHOWN ? ['  and ' + (entries.length - SHOWN) + ' more (--json lists all)'] : [])] : []);
const withReason = (entries) => entries.map((entry) => entry.path + ': ' + (entry.why ?? entry.reason));
const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

const elsewhere = (verb) => 'agenv machine transfer ' + verb + ' runs robocopy, which exists only on Windows. On macOS and Linux use rsync: rsync -a --exclude node_modules <folder> <destination>/'
  + (verb === 'move' ? ', with --checksum --remove-source-files so that it compares contents before it removes a source file' : '')
  + '. agenv machine transfer pack works on every platform and leaves out everything that can be had again.';

function previewLines(verb, plan) {
  const { move, files, bytes, copies, copyBytes, updates, same } = plan;
  return [
    verb + ': ' + plural(files, 'file') + ' (' + bytes + ' bytes) selected, ' + copies + ' to copy (' + copyBytes + ' bytes), ' + updates + ' of them over an older copy, ' + same + ' already at the destination',
    'Destination: ' + plan.destination + ' (' + plan.availableBytes + ' bytes free, ' + plan.neededBytes + ' needed)',
    ...(plan.neededBytes > plan.availableBytes ? ['The copy does not fit. Choose fewer folders or another drive.'] : []),
    ...(move ? ['A source file is removed only after rclone found its contents equal to its copy.'] : []),
    ...listed('Replaces a newer file at the destination:', plan.replaces),
    ...Object.entries(plan.leftOutByReason).map(([reason, count]) => count + ' left out: ' + reason),
    ...listed('Folders left out:', plan.leftOut.map((entry) => entry.path)),
    ...listed('Not read, so not copied and kept where it is:', withReason(plan.unread)),
  ];
}

export async function transferBulk(verb, values, m, folder) {
  if (m.platform !== 'win32') throw new TransferError(elsewhere(verb), EXIT.failure);
  const { env, home } = m;
  const start = m.run ?? run;
  const { exe, version } = await findRclone({ env, run: start });
  const plan = await planBulk({ move: verb === 'move', roots: values.root, destination: path.resolve(folder), home, again: rebuildable({ home, env }), onlineOnly: (folders) => (m.onlineOnlyFiles ?? onlineOnlyFiles)(folders, env) });
  const { trees, ...report } = plan;
  const lines = [...previewLines(verb, plan), 'robocopy copies, and rclone ' + version + ' at ' + exe + ' compares'];
  const incomplete = plan.unread.length ? { status: 'incomplete', exitCode: EXIT.failure } : null;
  if (!plan.pending) return { ...(incomplete ?? { status: 'satisfied', exitCode: EXIT.ok }), ...report, lines: [...lines, 'Nothing to ' + verb + '.'] };
  if (values.approve === undefined) return { status: 'needs-approval', exitCode: EXIT.userAction, ...report, lines: [...lines, 'Nothing was written. Review this, then repeat with --approve ' + plan.approval] };
  if (values.approve !== plan.approval) throw new TransferError('What would be left out or replaced changed since that preview. Preview again.', EXIT.conflict);
  const done = await runBulk(plan, { rclone: exe, env, run: start, signal: m.signal, progress: m.progress });
  const outcome = done.failed.length ? { status: 'incomplete', exitCode: EXIT.failure } : incomplete ?? { status: 'changed', exitCode: EXIT.ok };
  return { ...outcome, ...report, ...done, lines: [
    verb + ': ' + plural(done.copied, 'file') + ' (' + done.copiedBytes + ' bytes) copied and compared, ' + plan.same + ' already there'
      + (plan.move ? ', ' + done.removed + ' removed from the source' : ''),
    ...Object.entries(plan.leftOutByReason).map(([reason, count]) => count + ' left out: ' + reason),
    ...listed('Not read, so not copied and kept where it is:', withReason(plan.unread)),
    ...listed('Failed and kept at the source:', withReason(done.failed)),
    ...(done.logs ? ['Logs: ' + done.logs] : []),
    ...(done.failed.length ? ['Close the programs that hold these files, delete a copy whose contents differ, and preview again. Only what differs is copied.'] : []),
    ...(outcome.status === 'incomplete' ? ['This ' + verb + ' is not complete.'] : []),
  ] };
}
