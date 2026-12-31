// The lists of a profile manifest a person changes with agenv lists, and how one change is planned. Two kinds:
// a list agenv save never adds to from the machine (DECLARED: npmGlobals, whose save only re-pins the packages
// it already names, pathEntries, skillPackages, codexPlugins.marketplace and keepSuperseded), whose items a person adds and
// removes one at a time; and a list save fills whole from the machine (FILLED: each packageLists manager,
// ghExtensions, vscodeExtensions, windowsSettings, skillLinks.repositories, sealedSecrets), which save reads only once the manifest names it, so a person starts
// or stops one whole and never edits its items. Every other key is refused with what keeps it (COVERAGE in
// src/profiles/sections.mjs). A change is the manifest text with one span inserted or cut (src/json-text.mjs), shown as the
// lines it changes, and its digest binds the bytes it was planned from, so a manifest changed since the preview
// writes nothing.
import path from 'node:path';
import { digest, sha256 } from '../canonical.mjs';
import { appendItem, appendMember, at, removeItem, removeMember, spans, style } from '../json-text.mjs';
import { npmName, npmPin } from '../list-npm-globals.mjs';
import { sourceKey } from '../list-skill-packages.mjs';
import { LISTS } from './lists.mjs';
import { COVERAGE } from './sections.mjs';
import { SUPERSEDABLE } from '../superseded.mjs';

export class ListChangeError extends Error {}

const slashes = (p) => String(p).replaceAll('\\', '/').replace(/\/+$/, '');

// Per list: the value the manifest stores for an item a person types, the identity two values share when
// they name one entry, what a preview shows of a stored value, and a refusal for an item the list cannot take.
export const DECLARED = Object.freeze({
  // Only the declared packages are tracked (src/list-npm-globals.mjs), and save re-pins each to the version npm
  // reports, so an item names the exact version load installs; a name alone never reads back as installed.
  npmGlobals: {
    stored: (item) => item,
    id: (v) => npmName(String(v)),
    shown: (v) => v,
    // remove takes the item as stored, or the package name alone.
    matches: (v, item) => v === item || (npmName(item) === item && npmName(v) === item),
    refuse: (item) => (npmPin(item) ? null : 'an npmGlobals item names the exact version load installs, as <name>@1.2.3 and as agenv save pins it; ' + item + ' does not'),
  },
  // A folder on the user PATH, written as the profile's other paths are: from a home token on another
  // machine's home, or a path every machine shares.
  pathEntries: {
    stored: (item) => item,
    id: (v) => slashes(v),
    shown: (v) => v,
    matches: (v, item) => slashes(v) === slashes(item),
    refuse: (item, { home }) => {
      if (/^\{[A-Z_]+\}/.test(item)) return null;
      if (!path.win32.isAbsolute(item) && !path.posix.isAbsolute(item)) return item + ' is relative; a pathEntries item starts at {HOME} or is an absolute path';
      const h = slashes(home).toLowerCase();
      const p = slashes(item).toLowerCase();
      return p === h || p.startsWith(h + '/') ? item + ' is under this home; write it as {HOME}' + slashes(item).slice(h.length) + ' so it names the home of the machine that loads it' : null;
    },
  },
  // A source the skills CLI installs with skillInstall.args; the skills lock records it by address, so two
  // spellings of one repository (a .git suffix, a trailing slash, case) are one source.
  skillPackages: {
    stored: (item) => ({ source: item }),
    id: (v) => sourceKey(v?.source ?? v),
    shown: (v) => v?.source ?? JSON.stringify(v),
    matches: (v, item) => sourceKey(v?.source ?? '') === sourceKey(item),
    refuse: (item) => (/\s/.test(item) ? 'a skillPackages source is one address with no spaces: ' + item : null),
  },
  // A Codex plugin load adds from the marketplace codexPlugins.marketplaces gives an address (src/list-codex.mjs).
  'codexPlugins.marketplace': {
    stored: (item) => item,
    id: (v) => String(v),
    shown: (v) => v,
    matches: (v, item) => v === item,
    refuse: (item) => (/^[^@\s]+@[^@\s]+$/.test(item) ? null : 'a codexPlugins.marketplace item is <plugin>@<marketplace>, as codex plugin add takes it: ' + item),
  },
  // An item load installs although its maker replaced it (src/superseded.mjs), as <list>:<item> without a version.
  keepSuperseded: {
    stored: (item) => item,
    id: (v) => String(v).toLowerCase(),
    shown: (v) => v,
    matches: (v, item) => String(v).toLowerCase() === item.toLowerCase(),
    refuse: (item) => (SUPERSEDABLE.some((list) => item.startsWith(list + ':') && item.length > list.length + 1) ? null : 'a keepSuperseded item is <list>:<item>, with the list one of ' + SUPERSEDABLE.join(', ') + ': ' + item),
  },
});

// The lists save fills whole from the machine: one per package manager, gh extensions, VS Code extensions, Windows settings,
// the repositories skills come from and the names of kept secrets.
export const FILLED = Object.freeze(LISTS.map((l) => l.key).filter((k) => k.startsWith('packageLists.') || ['ghExtensions', 'vscodeExtensions', 'windowsSettings', 'skillLinks.repositories', 'sealedSecrets'].includes(k)));

export const TAKES = 'agenv lists takes add or remove, a list key and an item for ' + Object.keys(DECLARED).join(', ') + ', or a list agenv save fills (packageLists.<manager>, ghExtensions, vscodeExtensions, windowsSettings, skillLinks.repositories, sealedSecrets) and no item to start or stop it';

function refusal(key) {
  const top = key.split('.')[0];
  const c = COVERAGE[top];
  if (!c || (key !== top && !LISTS.some((l) => l.key === key || l.key.startsWith(key + '.')))) return TAKES + ', not: ' + key;
  return key + ' is not a list agenv lists changes: ' + (c.save.how ? 'agenv save keeps it (' + c.save.how + ')' : c.save.excluded);
}

// The lines a change touches, numbered as in the file: each line it takes out with -, each it writes with +.
export function changedLines(before, after) {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return [...a.slice(p, a.length - s).map((l, i) => '- ' + (p + i + 1) + ' ' + l), ...b.slice(p, b.length - s).map((l, i) => '+ ' + (p + i + 1) + ' ' + l)];
}

// The manifest text after verb (add or remove) of item in the list key, with what it shows and its digest.
// text is manifest.json as read; home is this machine's, which a pathEntries item may not name.
export function planListChange({ text, verb, key, item, home, dataRoot }) {
  const root = spans(text);
  const s = style(text, root);
  const node = at(root, key);
  // A list inside a section (packageLists.uvTools, codexPlugins.marketplace) is added to that section, or with it.
  const [parentKey, leaf] = key.includes('.') ? [key.slice(0, key.lastIndexOf('.')), key.slice(key.lastIndexOf('.') + 1)] : [null, key];
  const parent = parentKey ? at(root, parentKey) : root;
  if (parent && parent.type !== 'object' && (DECLARED[key] || FILLED.includes(key))) throw new ListChangeError(parentKey + ' in manifest.json is not an object');
  let next;
  let shown;
  if (DECLARED[key]) {
    const d = DECLARED[key];
    if (item === undefined) throw new ListChangeError(verb + ' ' + key + ' names no item: agenv lists ' + verb + ' ' + key + ' <item>');
    if (node && node.type !== 'array') throw new ListChangeError(key + ' in manifest.json is not a list');
    const values = node ? JSON.parse(text.slice(node.start, node.end)) : [];
    if (verb === 'add') {
      const why = d.refuse(item, { home });
      if (why) throw new ListChangeError(why);
      const held = values.find((v) => d.id(v) === d.id(d.stored(item)));
      if (held !== undefined) throw new ListChangeError(key + ' already holds ' + d.shown(held) + '; remove it first to change it');
      next = node ? appendItem(text, node, d.stored(item), s) : parent ? appendMember(text, parent, leaf, [d.stored(item)], s) : appendMember(text, root, parentKey, { [leaf]: [d.stored(item)] }, s);
      shown = d.shown(d.stored(item));
    } else {
      const found = values.map((v, i) => [v, i]).filter(([v]) => d.matches(v, item));
      if (!found.length) {
        const same = values.find((v) => d.id(v) === d.id(d.stored(item)));
        throw new ListChangeError(key + ' holds no ' + item + (same !== undefined ? '; it holds ' + d.shown(same) : ''));
      }
      if (found.length > 1) throw new ListChangeError(key + ' holds ' + item + ' more than once (' + found.map(([v]) => d.shown(v)).join(', ') + '); remove it by its full spelling');
      next = removeItem(text, node, found[0][1]);
      shown = d.shown(found[0][0]);
    }
  } else if (FILLED.includes(key)) {
    if (item !== undefined) throw new ListChangeError('agenv save fills ' + key + ' from what this machine holds, so an item joins or leaves it there: install or remove it on this machine and run agenv save; agenv lists ' + verb + ' ' + key + ' with no item ' + (verb === 'add' ? 'starts' : 'stops') + ' keeping the whole list');
    const index = parent ? parent.members.findIndex((m) => m.key === leaf) : -1;
    if (verb === 'add') {
      if (index >= 0) throw new ListChangeError('the profile already keeps ' + key + '; agenv save fills it');
      next = parent ? appendMember(text, parent, leaf, [], s) : appendMember(text, root, parentKey, { [leaf]: [] }, s);
    } else {
      if (index < 0) throw new ListChangeError('the profile keeps no ' + key);
      next = removeMember(text, parent, index);
    }
    shown = null;
  } else throw new ListChangeError(refusal(key));
  const before = sha256(text);
  const after = sha256(next);
  return { verb, key, item: shown, text: next, change: changedLines(text, next), before, after, digest: digest({ action: 'lists-' + verb, dataRoot, key, item: shown, before, after }) };
}
