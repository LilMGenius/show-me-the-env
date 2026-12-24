#!/usr/bin/env node
// A skill a host serves from a global root and also from an enabled plugin of its own is listed twice, and the
// host may load the stale copy (2026-10-28: a hand-installed dev-visualizer beside the codexclaw one).
// The same holds for the links a trusted project carries in its own .agents/skills and .claude/skills, which
// the host reads whenever a session opens that checkout (2026-11-20: openflirt's fifteen skills listed twice
// beside its installed plugin). Matches by folder name only. An entry that resolves to the plugin's own skill
// folder (junction or symlink) is one skill, not a twin. Each folder is held against the plugins of the host that
// reads it (scripts/plugin-skills.mjs), at the version that host loads: a Codex plugin's skill that Claude Code
// runs from a link is listed there once (2026-12-24: 66 of the 85 twins this named were across hosts).
// Known gap: Codex scans .agents/skills in every folder from the working directory up to the repository root
// and /etc/codex/skills (developers.openai.com/codex/skills), and this reads only a trusted project's root, so a
// nested folder's links and the admin root are unchecked until one of them duplicates a plugin skill here.
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudePlugins, codexCatalog, codexPlugins } from './plugin-skills.mjs';

function dirs(parent) {
  try { return readdirSync(parent, { withFileTypes: true }).filter((e) => !e.name.startsWith('.') || e.name === '.system'); } catch { return []; }
}

function linkedSkills(roots, scope) {
  const out = [];
  for (const [host, root] of roots) {
    for (const e of dirs(root)) {
      if (e.name === '.system') continue;
      const dir = path.join(root, e.name);
      if (existsSync(dir)) out.push({ name: e.name, dir, scope, host });
    }
  }
  return out;
}

const rootsIn = (dir) => [['codex', path.join(dir, '.agents', 'skills')], ['claude', path.join(dir, '.claude', 'skills')]];
const globalSkills = (home) => linkedSkills([...rootsIn(home), ['codex', path.join(home, '.codex', 'skills')]], 'global');

// Checkouts the founder trusted in Codex's config, whose own link folders the host reads when one is opened.
// The TOML header escapes each backslash of the path, so the path is read back by undoing exactly that.
// A trusted home is no project of its own: its link folders are the global ones.
function projectSkills(home) {
  let config;
  try { config = readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8'); } catch { return []; }
  const roots = [...config.matchAll(/^\[projects\."(.+)"\]\s*$/gm)].map((m) => m[1].replaceAll('\\\\', '\\'));
  return linkedSkills(roots.filter((p) => path.relative(home, p) !== '').flatMap(rootsIn), 'project');
}

// Codex's own list of its enabled plugins, asked of its command unless a caller already holds it. A host whose list cannot be read
// throws, since no twin found there would say nothing.
export function skillTwins(home = os.homedir(), catalog = codexCatalog({ home })) {
  const plugins = { codex: codexPlugins(catalog, home), claude: claudePlugins(home) };
  for (const [host, list] of Object.entries(plugins)) if (!list) throw new Error('the ' + host + ' plugin list could not be read');
  const out = [];
  for (const g of [...globalSkills(home), ...projectSkills(home)]) {
    const real = realpathSync(g.dir);
    for (const p of plugins[g.host]) {
      const dir = p.skills.get(g.name.toLowerCase());
      if (!dir || realpathSync(dir) === real) continue;
      out.push({ name: g.name, global: g.dir, scope: g.scope, host: g.host, plugin: dir, linked: lstatSync(g.dir).isSymbolicLink() });
    }
  }
  return out;
}

// What to do about one twin. The skill link pass takes its own link away on its next run, so a link that stays was made by something else.
function repair(f) {
  if (f.scope === 'project') return 'a checkout developed here is linked, not installed: uninstall the plugin, and the skill link pass links the checkout once skillLinks.discover finds its repository';
  if (f.linked) return 'the agenv-skill-links task takes its own link away on its next run; a link it did not make is for its maker to remove, or uninstall the plugin to use the linked skill';
  return 'delete the global copy, the plugin ships the current one';
}

function main() {
  const i = process.argv.indexOf('--home');
  let found;
  try { found = skillTwins(i > 0 ? process.argv[i + 1] : os.homedir()); } catch (e) { console.log('skill-twins: ' + e.message + ', so no twin of its skills could be looked for'); process.exit(1); }
  for (const f of found) console.log('skill-twins: ' + f.name + ' is listed twice, ' + f.scope + ' ' + f.global + ' and plugin ' + f.plugin + '; ' + repair(f));
  console.log('skill-twins: ' + found.length + ' twins');
  process.exit(found.length ? 1 : 0);
}

if (realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();
