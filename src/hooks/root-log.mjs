// The line root-watch.log gets for each root a scan puts back, written and read here alone.
//
// Every hook a session ran from a root while the root was vacant failed, and
// Codex keeps no record of those runs, so once the watcher has put the root
// back its own restore lines are all that tells of the gap (CASE-46).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const WATCH_LOG = 'root-watch.log';

// How the restore of a vacant root ends its line, before it says how the root came back when that was
// from a retained bundle.
const FOUND_GONE = ' ms after this scan found it gone';
const RESTORED_BY = { spare: 'from its spare', copy: 'by a copy of its bundle' };
// Then the stages of that restore: when the scan found the root gone, and how many ms later the
// restore of the root started, the check of what goes in ended, the root was whole again and it was
// checked against its bundle, so the log tells where the time went (CASE-48) and placed minus
// started splits into checking and moving (CASE-49). A line written before the check had its own
// stage still parses.
const STAGES = '; found (\\S+Z), started \\+(\\d+) ms(?:, checked \\+(\\d+) ms)?, placed \\+(\\d+) ms, confirmed \\+(\\d+) ms';
const stages = (found, { started, checked, placed, confirmed }) => '; found ' + new Date(found).toISOString()
  + ', started +' + (started - found) + ' ms, checked +' + (checked - found) + ' ms, placed +' + (placed - found)
  + ' ms, confirmed +' + (confirmed - found) + ' ms';

// s is the plan's finding for the root. how says which way its own bundle went back, and is null for a
// copy of the installed version. times are the Date.now() of each stage, for a root that was vacant.
export function restoredLine(s, { vacant, how, times }) {
  return (how
    ? 'restored original plugin bundle ' + s.plugin + '/' + s.version + ' (' + s.marketplace + ')'
    : (s.state === 'missing' ? 'restored removed root ' : 'recopied ') + s.plugin + '/' + s.version
      + ' as a copy of ' + s.currentVersion + ' for the sessions still running from it (' + s.marketplace + ')')
    + (vacant ? ', ' + (times.placed - s.found) + FOUND_GONE : '')
    + (how ? ', ' + RESTORED_BY[how] : '')
    + (vacant ? stages(s.found, times) : '');
}

// One entry per vacant root restored in the last 24 hours: when the scan found it gone,
// how many milliseconds later it was back, and from what when the line says. A
// line also carries when its root was found gone and when its restore started
// and was checked (CASE-48); one written before then is dated back from the
// time it was logged, which a line a restore thread finished late puts too late.
const VACANCY_WINDOW_MS = 24 * 60 * 60 * 1000;
const VACANCY = new RegExp('^(\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d)\\tpid=\\d+\\tevent='
  + '(?:restored original plugin bundle|restored removed root|recopied) (\\S+) .*\\(([^()]+)\\), (\\d+)' + FOUND_GONE
  + '(?:, (' + Object.values(RESTORED_BY).join('|') + '))?(?:' + STAGES + ')?$');

export function readVacancies(host, now = Date.now()) {
  let text;
  try { text = readFileSync(join(host.stateDir, WATCH_LOG), 'utf8'); } catch { return []; }
  return text.split('\n').flatMap((line) => {
    const match = line.trimEnd().match(VACANCY);
    const back = match && Date.parse(match[1] + 'Z');
    if (!match || !(now - back < VACANCY_WINDOW_MS)) return [];
    const ms = Number(match[4]);
    const found = Date.parse(match[6]);
    return [{ root: match[2], marketplace: match[3], foundGone: Number.isFinite(found) ? found : back - ms, ms, how: match[5],
      started: match[7] && Number(match[7]), checked: match[8] && Number(match[8]), confirmed: match[10] && Number(match[10]) }];
  });
}
