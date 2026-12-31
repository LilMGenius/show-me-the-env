// Which of a profile's declarations installs a program it names twice, as a pinned tool and as a package. The
// ids come from the adapters (packages and suppliedBy in src/lifecycle.mjs); docs/LISTS.md, One program, one
// install, owns the rules.

const key = (id) => id.toLowerCase();

// The packages of one manager that are the profile's tools, each with its tool id.
export function toolPackages(profile, registry, manager) {
  return new Map((profile.tools ?? []).flatMap(({ id }) => (registry.get(id)?.packages?.[manager] ?? []).map((name) => [name, id])));
}

// toolPlan is what planTools found the tools need, and winget the winget packages this load may install. A tool
// this load installs gives way to a package that brings it with more (Git for Windows, the OpenCodex app), and,
// when agenv cannot install its pin, to the package that is the same program. Its other actions go with it and are
// planned by the next load, which finds it installed. Every other package that is a tool is owned by that tool. A
// tool that another one waits for keeps its own route, since packages are installed after every tool.
export function settlePackages({ profile, registry, toolPlan, winget }) {
  const listed = new Set(winget.map((item) => key(item.replace(/^winget:/, ''))));
  const names = (ids) => ids?.winget?.some((id) => listed.has(key(id)));
  const awaited = new Set(toolPlan.filter((t) => t.preflight?.status !== 'blocked').flatMap((t) => t.after.filter((a) => a !== t.id)));
  const given = new Set(toolPlan.filter((t) => {
    const adapter = registry.get(t.id);
    return t.operation === 'install' && !awaited.has(t.id) && (names(adapter?.suppliedBy) || (t.preflight?.status === 'blocked' && names(adapter?.packages)));
  }).map((t) => t.id));
  const owned = new Map([...toolPackages(profile, registry, 'winget')].filter(([, id]) => !given.has(id)).map(([name, id]) => [key(name), id]));
  return { toolPlan: toolPlan.filter((t) => !given.has(t.id)).map((t) => ({ ...t, after: t.after.filter((a) => !given.has(a)) })), owned };
}
