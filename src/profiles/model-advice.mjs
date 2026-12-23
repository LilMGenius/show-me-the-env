import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { codexHome } from '../../adapters/opencodex/adapter.mjs';
import { tomlLines } from './codex.mjs';

// A model is usable evidence only when the local catalog names it. History,
// disabled lists and models selected by a different client have other owners.
const modelId = /^(?!sk-|gh[pousr]_|github_pat_)[\w.-]+(?:\/[\w.-]+)*$/i;

function family(id) {
  const name = id.split('/').at(-1);
  const parts = /^(.+?)[.-](\d+(?:[.-]\d+)*)$/.exec(name);
  return { name: parts?.[1] ?? name, version: parts?.[2].replaceAll('-', '.') ?? '' };
}

function replacement(id, models, image) {
  const old = family(id);
  const candidates = models.filter(m => {
    if (m.visibility === 'hide' || m.supported_in_api === false) return false;
    if (image && (!Array.isArray(m.input_modalities) || !m.input_modalities.includes('image'))) return false;
    const next = family(m.slug);
    return next.name === old.name && compare(next.version, old.version) >= 0;
  });
  candidates.sort((a, b) => compare(family(b.slug).version, family(a.slug).version));
  return candidates[0]?.slug ?? null;
}

const compare = (a, b) => a.localeCompare(b, 'en', { numeric: true });

function selections(text) {
  let table = '';
  const values = new Map();
  for (const { line, syntax, header } of tomlLines(text)) {
    if (!syntax) continue;
    if (header) table = /^\s*\[\s*agents\s*\]/.test(line) ? 'agents.' : 'other.';
    const pair = /^\s*([\w.]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*(?:#.*)?$/.exec(line.trimEnd());
    if (pair) values.set(table + pair[1], pair[3] ?? JSON.parse('"' + pair[2] + '"'));
  }
  return values;
}

export function modelAdvice(ctx) {
  const suggestions = [], warnings = [];
  const report = { suggestions, warnings };
  const root = codexHome(ctx);
  function inspect(file, read, fallback) {
    if (!existsSync(file)) return fallback;
    try { return read(readFileSync(file, 'utf8')); }
    catch { warnings.push('Could not check model selections in ' + path.basename(file)); return fallback; }
  }
  const config = inspect(path.join(root, 'config.toml'), selections, new Map());
  const file = config.get('model_catalog_json') ?? 'opencodex-catalog.json';
  if (path.basename(file) !== 'opencodex-catalog.json') return report;
  const catalog = path.resolve(root, file);
  if (!config.has('model_catalog_json') && !existsSync(catalog)) return report;
  const raw = inspect(catalog, JSON.parse, null);
  const models = Array.isArray(raw?.models) ? raw.models.filter(m => typeof m?.slug === 'string' && modelId.test(m.slug)) : [];
  if (!models.length) {
    if (!warnings.length) warnings.push('No local model catalog entries. Run ocx sync before checking model selections.');
    return report;
  }
  const available = new Set(models.map(m => m.slug));
  function check(source, key, model, image = false) {
    if (typeof model !== 'string' || !modelId.test(model) || available.has(model)) return;
    suggestions.push({ source, key, model, replacement: replacement(model, models, image) });
  }
  for (const key of ['model', 'agents.default_subagent_model']) check('config.toml', key, config.get(key));
  const proxy = inspect(path.join(ctx.home, '.opencodex', 'config.json'), JSON.parse, {});
  check('OpenCodex', 'injectionModel', proxy?.injectionModel);
  for (const key of ['codexMainAccountHardLockFallback', 'visionSidecar', 'webSearchSidecar']) {
    check('OpenCodex', key + '.model', proxy?.[key]?.model, key === 'visionSidecar');
  }
  if (Array.isArray(proxy?.subagentModels)) proxy.subagentModels.forEach((id, i) => check('OpenCodex', 'subagentModels[' + i + ']', id));
  const agents = path.join(root, 'agents');
  if (existsSync(agents)) {
    let entries = [];
    try { entries = readdirSync(agents, { withFileTypes: true }); }
    catch { warnings.push('Could not read Codex agent settings.'); }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.toml')) continue;
      const values = inspect(path.join(agents, entry.name), selections, new Map());
      check('agents/' + entry.name, 'model', values.get('model'));
    }
  }
  const roles = inspect(path.join(agents, '.lazycodex-agent-models.json'), JSON.parse, {});
  const omo = inspect(path.join(ctx.home, '.omo', 'omo.jsonc'), JSON.parse, {});
  for (const [name, group] of [['LazyCodex', roles], ['OMO Codex', omo?.['[codex]']?.agents]]) {
    for (const [key, role] of Object.entries(group ?? {})) check(name, key + '.model', role?.model);
  }
  return report;
}

export function adviceLines({ warnings, suggestions }) {
  return [...warnings, ...suggestions.map(({ source, key, model, replacement }) =>
    source + ' ' + key + ' uses ' + model + ', absent from the local catalog. ' +
    (replacement ? 'Consider ' + replacement + '.' : 'No matching replacement found.'))];
}
