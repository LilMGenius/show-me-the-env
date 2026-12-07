import { readFileSync } from 'node:fs';
import { EXIT } from '../exit-codes.mjs';
import { QueueConflictError, queueRowFault, updateQueue } from '../machines/queue-rows.mjs';
import { UsageError } from './context.mjs';

const USAGE = [
  'usage: agenv queue add --queue <file> --from <row.json>',
  '       agenv queue edit --queue <file> --id <id> --from <patch.json>',
  '       agenv queue remove --queue <file> --id <id>',
].join('\n');

function readObject(file) {
  let value;
  try { value = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { throw new UsageError('Cannot read JSON from ' + file + ': ' + e.message); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UsageError(file + ' must contain one JSON object');
  return value;
}

function changeRow(queue, { action, id, input }) {
  const matching = queue.units.flatMap((row, index) => row?.id === id ? [index] : []);
  if (action === 'add') {
    if (matching.length) throw new UsageError('Queue already contains ID ' + id);
    queue.units.push(input);
    return;
  }
  if (matching.length !== 1) throw new UsageError(matching.length ? 'Queue contains duplicate ID ' + id : 'Queue has no row with ID ' + id);
  const [index] = matching;
  if (action === 'remove') {
    queue.units.splice(index, 1);
    return;
  }
  const row = { ...queue.units[index], ...input };
  const fault = queueRowFault(row);
  if (fault) throw new UsageError(id + ': ' + fault);
  queue.units[index] = row;
}

export async function queueCommand(values, { args }) {
  const [action, ...extra] = args;
  const { queue: file, from, id } = values;
  if (!file || extra.length || !['add', 'edit', 'remove'].includes(action)
      || (action === 'remove' ? from !== undefined : !from)
      || (action === 'add' ? id !== undefined : !id?.trim())) throw new UsageError(USAGE);
  const input = action === 'remove' ? null : readObject(from);
  if (action === 'add') {
    const fault = queueRowFault(input);
    if (fault) throw new UsageError(from + ': ' + fault);
  } else if (action === 'edit' && Object.hasOwn(input, 'id')) {
    throw new UsageError('The selected ID cannot be edited; omit id from the patch');
  }
  const rowId = action === 'add' ? input.id : id;
  try { await updateQueue(file, (queue) => changeRow(queue, { action, id: rowId, input }), 'operator:' + action); }
  catch (e) {
    if (e instanceof UsageError) throw e;
    throw new UsageError('agenv queue: ' + e.message, e instanceof QueueConflictError ? EXIT.conflict : EXIT.failure);
  }
  return { status: 'satisfied', exitCode: EXIT.ok, id: rowId, action, lines: ['Queue ' + action + ': ' + rowId] };
}
