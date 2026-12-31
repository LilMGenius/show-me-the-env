// The profile's skillLinks list: the skills of this machine's checkouts, junctioned into the agent skill folders.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { discoverSync } from '../scripts/skill-sources.mjs';
import { digest } from './canonical.mjs';
import { item } from './list-program.mjs';
import { pathKey, runManagedCommand } from './managed-command.mjs';
import { expandTokens } from './portable.mjs';

// One discovery per profile, home and PATH for a minute, so a plan, its reads and its applies link
// what one discovery found and ask GitHub once. again, the environment to run in, discovers anew after a
// clone, and what GitHub said of the other repositories in this load still holds.
const discoveries = new Map();
export function discovered(p, ctx, again) {
  const env = again ?? ctx.env ?? process.env;
  if (again) discoveries.clear();
  const key = digest({ skillLinks: p.skillLinks ?? null, home: ctx.home, path: env[pathKey(env)] ?? '' });
  const had = discoveries.get(key);
  if (had && Date.now() - had.at < 60_000) return had.result;
  const result = discoverSync({ skillLinks: p.skillLinks, home: ctx.home, env, known: (ctx.githubStates ??= new Map()) });
  discoveries.set(key, { at: Date.now(), result });
  return result;
}
const unlinked = (p, ctx) => (p.skillLinks?.discover ? discovered(p, ctx).collisions : []);

export function linkSkills(ctx, source, apply, skip = []) {
  const script = path.join(ctx.applicationRoot, 'scripts', 'link-skills.mjs');
  const targets = [path.join(ctx.home, '.agents', 'skills'), path.join(ctx.home, '.claude', 'skills')];
  return runManagedCommand(ctx, ['node', script, '--source', source, ...targets.flatMap((t) => ['--target', t]), ...skip.flatMap((n) => ['--skip', n]), '--link-mode', 'junction', '--prune', ...(apply ? ['--apply'] : [])], { fresh: true, timeoutMs: 300_000 });
}

export const skillLinksList = {
  key: 'skillLinks',
  // Each source's skills junctioned into the agent skill roots by the same script the hidden
  // agenv-skill-links task runs; its audit says how many links are missing. With skillLinks.discover
  // the sources are the ones scripts/skill-sources.mjs finds, and a skill name two of them ship is
  // linked by neither; a profile that lists its sources keeps its list.
  items: (p, ctx) => {
    if (p.skillLinks?.discover) return discovered(p, ctx).linked.flatMap((l) => l.sources.map((s) => item('skillLinks', s)));
    return (p.skillLinks?.sources ?? []).map((s) => { const dir = expandTokens(s, { home: ctx.home, cliProxyApiHome: ctx.cliProxyApiHome, windows: ctx.platform === 'win32' }); return item('skillLinks', dir, existsSync(dir) ? {} : { block: { status: 'unsupported', code: 'checkout-missing', reason: dir + ' is not here; clone that checkout and load again' } }); });
  },
  // What discovery could not link is shown beside the list's counts.
  note: (ctx, p) => {
    const alerts = p?.skillLinks?.discover ? discovered(p, ctx).alerts : [];
    return alerts.length ? alerts.length + ' discovery alert' + (alerts.length === 1 ? '' : 's') + ': ' + alerts.map((a) => a.message).join('; ') : null;
  },
  // A root this machine does not have is another machine's; a repository or a root that would not answer may hold skills.
  unread: (ctx, p) => (p.skillLinks?.discover ? discovered(p, ctx).alerts : []).filter((a) => a.kind === 'github' || (a.kind === 'root' && a.code !== 'ENOENT')).map((a) => a.message),
  read: async (ctx, p) => {
    const values = {};
    for (const e of skillLinksList.items(p, ctx).filter((x) => !x.block)) {
      const r = await linkSkills(ctx, e.item, false, unlinked(p, ctx));
      if (r.missing) return { ok: false, missing: true, reason: 'node is not on PATH' };
      if (r.status === 'satisfied') values[e.item] = Number(r.text.match(/(\d+) repairs/)?.[1] ?? NaN);
      else if (r.err?.startsWith('Skill link conflict: ')) {
        // Keep the affected paths within the plan's 1024-character reason.
        const reason = r.err.trim().replaceAll(ctx.home, '{HOME}');
        values[e.item] = { status: 'conflict', code: 'skill-conflict', reason: reason.length <= 1024 ? reason : reason.slice(0, 1019) + ' ...' };
      }
      else values[e.item] = { status: 'failed', code: 'list-unreadable', reason: r.reason };
    }
    return { ok: true, values };
  },
  present: (e, r) => r.values[e.item] === 0,
  problem: (e, r) => (typeof r.values[e.item] === 'object' ? r.values[e.item] : null),
  operation: 'configure', resource: (id) => 'config:skill-links/' + id, permissions: ['write-home'],
  apply: (ctx, e) => linkSkills(ctx, e.item, true, unlinked(e.profile, ctx)),
};
