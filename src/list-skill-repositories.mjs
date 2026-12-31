// The profile's skillLinks.repositories list: the GitHub repositories, as owner/name, whose skills discovery links on
// the machine a save runs on. Discovery links only the checkouts it finds, so a new machine silently lacked the
// skills of every repository nobody had cloned there; load clones each recorded one that has no checkout, and links
// its skills in the same action. docs/LISTS.md owns the rules, scripts/skill-sources.mjs what a source is.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { cloneRoot, here } from '../scripts/checkouts.mjs';
import { recorded, scan } from '../scripts/skill-sources.mjs';
import { locateManagedCommand, managedEnv, runManagedCommand } from './managed-command.mjs';

const KEY = 'skillLinks.repositories';
const NO_GIT = { ok: false, missing: true, reason: 'git is not on PATH' };
const NO_ROOTS = { ok: false, reason: 'skillLinks.discover names no roots to find or clone a checkout under' };
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const address = (repository) => 'https://github.com/' + repository + '.git';

// Git asks nothing: a sign-in window or prompt nobody expects would hold the load open. The empty GIT_ASKPASS also keeps git from
// the SSH_ASKPASS program Git Bash sets, which opens a window. Its messages stay English for SIGN_IN.
const runGit = (ctx, args, timeoutMs) => runManagedCommand(ctx, ['git', ...args], { fresh: true, timeoutMs, env: { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', GCM_INTERACTIVE: 'never', LC_ALL: 'C' } });
// What git prints without a sign-in that reaches the repository; GitHub answers "not found" for one the account may not read.
const SIGN_IN = /could not read (?:Username|Password)|Authentication failed|interactivity has been disabled|repository .*not found|returned error: 40[13]/i;
const refusal = (repository, r) => (SIGN_IN.test(r.err ?? '')
  ? { status: 'needs-consent', code: 'person-step', reason: 'sign in to GitHub on this machine with an account that can read ' + repository + ' (gh auth login, then gh auth setup-git), then load again to clone it' }
  : { status: 'failed', code: 'repository-unreadable', reason: repository + ' could not be read from GitHub: ' + r.reason });

// Why nothing can be cloned to an entry's folder, read when it is planned and again before git starts.
const blocked = (e) => (!e.to ? { status: 'unsupported', code: 'no-root', reason: 'no folder of skillLinks.discover.roots is on this machine or can be made here, so ' + e.item + ' has nowhere to go' }
  : here(e.to) ? { status: 'conflict', code: 'folder-in-the-way', reason: e.to + ' is there and is no checkout of ' + e.item + ', so it is left as it is; move it and load again' } : null);

// discovered and linkSkills are the skillLinks list's own (src/profiles/lists.mjs).
export const createSkillRepositoriesList = ({ item, discovered, linkSkills }) => ({
  key: KEY,
  owner: 'git',
  items(p, ctx) {
    const root = cloneRoot(p.skillLinks?.discover?.roots ?? [], ctx.home);
    return recorded(p.skillLinks ?? {}).map((r) => {
      const to = root && path.join(root, r.split('/')[1]);
      return item(KEY, r, to ? { to, inputs: { to } } : {});
    });
  },
  skipped({ skillLinks }) {
    const kept = recorded(skillLinks);
    return skillLinks.repositories.filter((r) => !kept.includes(r)).map((r) => r + (skillLinks.discover ? ' is left out by skillLinks.exclude or discover.owners' : ' needs skillLinks.discover, whose roots say where checkouts are'));
  },
  async read(ctx, p, entries = []) {
    const at = await locateManagedCommand(ctx, 'git', true);
    if (!at) return NO_GIT;
    const { missing, alerts } = scan({ skillLinks: p.skillLinks, home: ctx.home, env: await managedEnv(ctx, at, true) });
    const unread = alerts.find((a) => a.kind === 'root' && a.code !== 'ENOENT');
    if (unread) return { ok: false, reason: unread.message };
    const lacking = entries.filter((e) => missing.includes(e.item));
    const refused = {};
    await Promise.all(lacking.filter((e) => !blocked(e)).map(async (e) => {
      const r = await runGit(ctx, ['ls-remote', address(e.item), 'HEAD'], 60_000);
      if (r.status !== 'satisfied') refused[e.item] = refusal(e.item, r);
    }));
    const into = lacking.find((e) => e.to);
    return { ok: true, lacking: missing, refused, ...(into ? { note: 'a missing one is cloned into ' + path.dirname(into.to) } : {}) };
  },
  present: (e, r) => !r.lacking.includes(e.item),
  problem: (e, r) => (r.lacking.includes(e.item) ? blocked(e) ?? r.refused[e.item] ?? null : null),
  operation: 'configure', resource: (id) => 'config:skill-repository/' + id.toLowerCase(), permissions: ['network', 'write-home'], timeoutMs: 900_000,
  async apply(ctx, e) {
    const stop = blocked(e);
    if (stop) return { status: 'failed', reason: stop.reason };
    mkdirSync(path.dirname(e.to), { recursive: true });
    const r = await runGit(ctx, ['clone', address(e.item), e.to], 900_000);
    if (r.status !== 'satisfied') return { status: 'failed', reason: refusal(e.item, r).reason + (here(e.to) ? '; ' + e.to + ' holds a partial clone, so remove it first' : '') };
    const found = discovered(e.profile, ctx, await managedEnv(ctx, await locateManagedCommand(ctx, 'git', true), true));
    const source = found.linked.find((l) => same(l.repository, e.item));
    if (!source) {
      const why = found.skipped.find((s) => same(s.repository, e.item))?.cause ?? found.alerts.find((a) => same(a.repository, e.item))?.message;
      return { status: 'satisfied', note: 'cloned to ' + e.to + ', and none of its skills is linked' + (why ? ': ' + why : '') };
    }
    for (const dir of source.sources) {
      const linked = await linkSkills(ctx, dir, true, found.collisions);
      if (linked.status !== 'satisfied') return { status: 'failed', reason: 'cloned to ' + e.to + ', and its skills could not be linked: ' + linked.reason };
    }
    return { status: 'satisfied', note: 'cloned to ' + e.to + ' and linked ' + source.count + (source.count === 1 ? ' skill' : ' skills') };
  },
  // What discovery could not decide says nothing about the machine, so the list keeps what it held.
  async saveRead(ctx, p) {
    if (!p.skillLinks?.discover) return NO_ROOTS;
    if (!(await locateManagedCommand(ctx, 'git', true))) return NO_GIT;
    const found = discovered(p, ctx);
    const unread = found.alerts.find((a) => ['github', 'root', 'ambiguous'].includes(a.kind));
    return unread ? { ok: false, reason: unread.message } : { ok: true, have: found.linked.map((l) => l.repository) };
  },
  // GitHub reads a repository's name in any case, so a checkout whose origin is spelled another way changes nothing.
  save: (ctx, { declared, have }) => have.map((r) => declared.find((d) => same(d, r)) ?? r),
});
