// Which packages, extensions and apps their own makers replaced, so a load does not put the old one on a new
// machine beside its successor and a save says which ones the profile still carries. npm and VS Code publish
// this themselves and are asked. winget's manifest has no field for it (its 2026-12-31 schemas name none), so an
// app joins the table below, and only with the maker's own page saying it was replaced: two products a maker still ships side by
// side are not one. docs/LISTS.md, Superseded items, owns the rules.
const APPS = Object.freeze([
  { id: 'Microsoft.Teams.Classic', successor: 'Microsoft.Teams', source: 'https://learn.microsoft.com/microsoftteams/teams-classic-client-end-of-availability' },
]);

const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const npmName = (spec) => spec.replace(/(?<=.)@.*$/, '');

// An answer is a few kilobytes, so 15 seconds is a connection that will not give one.
async function ask(ctx, url) {
  const r = await (ctx.fetch ?? fetch)(url, { signal: AbortSignal.timeout(15_000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(url + ' answered ' + r.status);
  return r.json();
}

// The publisher's words on the newest release, since a deprecated older one only asks for an update. A name the
// public registry does not hold comes from another one, which is not asked.
async function npmReason(ctx, name) {
  const latest = await ask(ctx, 'https://registry.npmjs.org/' + name.replace('/', '%2f') + '/latest');
  return latest?.deprecated ? 'is deprecated on npm by its publisher: ' + latest.deprecated : null;
}

// The file VS Code itself reads for this (extensionsGallery.controlUrl in its product.json). An extension it marks
// deprecated and gives no replacement for is still the only one that does its work, so it stays.
async function extensionReasons(ctx, ids) {
  const control = await ask(ctx, 'https://main.vscode-cdn.net/extensions/marketplace.json');
  const deprecated = Object.entries(control?.deprecated ?? {});
  return ids.map((id) => {
    const by = deprecated.find(([k]) => same(k, id))?.[1];
    if (by?.extension?.id) return 'is replaced by ' + by.extension.id + ' in the VS Code marketplace';
    if (by?.settings?.length) return 'is replaced by VS Code itself (' + by.settings.join(', ') + ')';
    return null;
  });
}

// One failed answer stands for the registry: the rest are asked only once the first came.
async function npmReasons(ctx, names) {
  if (!names.length) return [];
  const first = await npmReason(ctx, names[0]);
  return [first, ...(await Promise.all(names.slice(1).map((n) => npmReason(ctx, n))))];
}

const appReasons = (ctx, ids) => ids.map((id) => {
  const by = APPS.find((a) => same(a.id, id));
  return by ? 'is replaced by ' + by.successor + ' (' + by.source + ')' : null;
});

// Per list: the identity of an item without its version or source, and who says it was replaced.
const NPM = { id: npmName, reasons: npmReasons };
const LISTS = {
  npmGlobals: NPM,
  'packageLists.bunGlobals': NPM,
  'packageLists.pnpmGlobals': NPM,
  'packageLists.wingetPackages': { id: (item) => item.replace(/^winget:/, ''), reasons: appReasons },
  vscodeExtensions: { id: (item) => item, reasons: extensionReasons },
};
export const SUPERSEDABLE = Object.freeze(Object.keys(LISTS));

// The items of one list their makers replaced, each with what replaced it and how to keep it, less the ones the
// profile's keepSuperseded names as <list>:<item>. unread says why nobody could be asked; nothing is left out then.
export async function supersededItems({ list, items, profile, ctx }) {
  const spec = LISTS[list];
  const replaced = new Map();
  const kept = profile.keepSuperseded ?? [];
  const open = spec ? items.filter((item) => !kept.some((k) => same(k, list + ':' + spec.id(item)))) : [];
  if (!open.length) return { replaced, unread: null };
  try {
    const reasons = await spec.reasons(ctx, open.map(spec.id));
    open.forEach((item, i) => { if (reasons[i]) replaced.set(item, item + ' ' + reasons[i] + '; to keep it run agenv lists add keepSuperseded ' + list + ':' + spec.id(item)); });
    return { replaced, unread: null };
  } catch (e) {
    return { replaced, unread: 'not checked for replaced items: ' + (e.cause?.code ?? e.message) };
  }
}
