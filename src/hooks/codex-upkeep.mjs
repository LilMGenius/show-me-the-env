// What the background repair does for Codex beyond hook files: it moves notify to the installed app, keeps the dispatcher in
// step with plugin updates and approvals once a person turned it on, and counts the hook runs that failed in the last day.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, readJson } from './env.mjs';
import { openCodex, serverAnswers } from './dispatch-codex.mjs';
import { readRecord, syncDispatch, turnOffDispatch } from './dispatch-switch.mjs';
import { failedRuns, outcomeLines, readOutcomes } from './outcomes.mjs';
import { repairNotify } from './notify.mjs';

const codexHome = normalize(join(HOME, '.codex'));
const outcomesFile = join(codexHome, 'agenv-hooks/last-outcomes.json');
const options = (codex) => ({
  codexHome, codex, answers: serverAnswers,
  source: fileURLToPath(new URL('../../hook-dispatch/server.mjs', import.meta.url)),
  // One path no release changes, so the server entry and the approval outlive an agenv update.
  serverFile: join(HOME, '.local/share/show-me-the-env/hook-dispatch/server.mjs'),
});

export async function codexUpkeep() {
  const lines = [];
  const codex = await openCodex(codexHome);
  try {
    const moved = await repairNotify(codex);
    if (moved) lines.push(moved);
    if (readRecord(codexHome)) lines.push(...(await syncDispatch(options(codex))).lines);
  } finally {
    codex.close();
  }
  const outcomes = await readOutcomes(codexHome);
  mkdirSync(dirname(outcomesFile), { recursive: true });
  writeFileSync(outcomesFile, JSON.stringify({ at: Date.now(), failed: failedRuns(outcomes) }));
  return lines;
}

export async function dispatchVerb(verb) {
  if (verb === 'status') {
    const record = readRecord(codexHome);
    return [record ? 'agenv runs ' + record.switchedOff.length + ' hooks for Codex' : 'the dispatcher is off, so Codex runs every hook itself'];
  }
  const codex = await openCodex(codexHome);
  try {
    return (await (verb === 'on' ? syncDispatch : turnOffDispatch)(options(codex))).lines;
  } finally {
    codex.close();
  }
}

export const codexOutcomes = async () => outcomeLines(await readOutcomes(codexHome));

// Said at session start from what the last background repair counted, since counting takes seconds.
export function lastOutcomes() {
  const read = readJson(outcomesFile);
  if (!read.ok) return 'hook runs of the last 24 hours not counted yet';
  return read.data.failed === null ? 'hook runs of the last 24 hours could not be read' : read.data.failed + ' hook run(s) failed in the last 24 hours';
}
