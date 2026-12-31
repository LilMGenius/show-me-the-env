// One test per documented CASE, each driving the real CLI against a fixture plugin in an isolated sandbox. Zero dependencies beyond
// node. The tests stand in cases/, one file per subject, and every file there runs.
//
//   node test/hooks/run.mjs
//
// Coverage is derived by the harness from the test names, so a test that proves a CASE must name it.
import { readdirSync } from 'node:fs';
import { openSessions, summarize } from './harness.mjs';

openSessions();
for (const file of readdirSync(new URL('./cases/', import.meta.url)).sort()) await import('./cases/' + file);

summarize('hook repair test suite', {
  'CASE-14': 'a work principle - never repair a machine by hand - not a code path a test can exercise',
});
