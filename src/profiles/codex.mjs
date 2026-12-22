// Codex owns approvals on each machine (HOOK-CASES, CASE-33). Only user declarations
// travel. Apply the same filter on load so an older snapshot cannot supply approvals.
import { digest } from '../canonical.mjs';
import { isGuardHook } from '../hooks/window-guard-install.mjs';

export const CODEX_CONFIG = 'configs/codex/config.toml';
export const CODEX_HOOKS = 'configs/codex/hooks.json';

function* tomlLines(text) {
  let quote = null;
  let depth = 0;
  for (const line of text.split(/(?<=\n)/)) {
    const syntax = !quote && depth === 0;
    yield { line, syntax, header: syntax && /^\s*\[/.test(line) };
    // A header inside a multiline command is data. Skip ordinary strings and comments.
    for (let i = 0; i < line.length; i++) {
      if (!quote && line[i] === '#') break;
      if (quote?.startsWith('"') && line[i] === '\\') { i++; continue; }
      if (quote) {
        if (line.startsWith(quote, i)) { i += quote.length - 1; quote = null; }
      } else if (line[i] === '"' || line[i] === "'") {
        quote = line.startsWith(line[i].repeat(3), i) ? line[i].repeat(3) : line[i];
        i += quote.length - 1;
      } else if (line[i] === '[' || line[i] === '{') {
        depth++;
      } else if (line[i] === ']' || line[i] === '}') {
        depth--;
      }
    }
  }
  if (quote) throw new Error('cannot safely separate local decisions in Codex config.toml');
}

// Keep Codex's project and hook decision tables verbatim on their own machine, including
// their original paths. Inline hook declarations are separate array tables and do travel.
function tables(text) {
  let settings = '';
  let local = '';
  let keep = false;
  for (const { line, header } of tomlLines(text)) {
    if (header) keep = /^\s*\[\s*(?:["']?projects["']?|["']?hooks["']?\s*\.\s*["']?state["']?)\s*[.\]]/.test(line);
    if (keep) local += line; else settings += line;
  }
  if (/\b(?:trusted_hash|trust_level)["']?\s*=/.test(settings)) throw new Error('cannot safely separate local decisions in Codex config.toml');
  return { settings, local };
}

const policyPath = /^[ \t]*(?:\[\[?[ \t]*)?(["']?)(approval_policy|sandbox_mode)\1[ \t]*[.=\]]/;
const policyString = /^([ \t]*(["']?)(?:approval_policy|sandbox_mode)\2[ \t]*=[ \t]*)(["'])([a-z-]+)\3([ \t]*(?:#[^\r\n]*)?)(\r?\n)?$/;

function policyEntries(text) {
  const entries = new Map();
  let topLevel = true;
  let index = -1;
  for (const { line, syntax, header } of tomlLines(text)) {
    index++;
    if (header) topLevel = false;
    if (!syntax || (!topLevel && !header)) continue;
    const key = policyPath.exec(line)?.[2];
    if (!key) continue;
    const scalar = topLevel && policyString.exec(line);
    entries.set(key, scalar ? { index, prefix: scalar[1], value: scalar[4], suffix: scalar[5] + (scalar[6] ?? '') } : null);
  }
  return entries;
}

// Only portable scalar defaults travel to runners. A local structured policy keeps
// its own representation, and routes, profiles, and trust decisions stay local.
export function runnerCodexDefaults(profile, live) {
  const desired = policyEntries(profile.replace(/^\uFEFF/, ''));
  if (![...desired.values()].some(Boolean)) return live;
  const current = (live ?? '').replace(/^\uFEFF/, '');
  const existing = policyEntries(current);
  const lines = current.split(/(?<=\n)/);
  const newline = current.includes('\r\n') ? '\r\n' : '\n';
  const added = [];
  for (const [key, setting] of desired) {
    if (!setting) continue;
    const local = existing.get(key);
    const value = JSON.stringify(setting.value);
    if (local && local.value !== setting.value) lines[local.index] = local.prefix + value + local.suffix;
    if (!existing.has(key)) added.push(key + ' = ' + value + newline);
  }
  return (live?.startsWith('\uFEFF') ? '\uFEFF' : '') + added.join('') + lines.join('');
}

function registrations(text) {
  const invalid = new Error('cannot merge invalid Codex hooks.json');
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw invalid; }
  const object = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!object(data)) throw invalid;
  data.hooks ??= {};
  if (!object(data.hooks)) throw invalid;
  for (const groups of Object.values(data.hooks)) {
    if (!Array.isArray(groups) || groups.some((g) => !Array.isArray(g?.hooks) || !g.hooks.every(object))) throw invalid;
  }
  return data;
}

function hookIdentities({ hooks, ...selector }) {
  return hooks.map((hook) => {
    const action = hook.type === 'command' && typeof hook.command === 'string'
      ? { type: hook.type, command: hook.command }
      : hook;
    return digest({ selector, action });
  });
}

export function codexSettings(repo, text, live = null) {
  if (repo === CODEX_CONFIG) {
    const { settings } = tables(text);
    if (live === null) return settings;
    const current = tables(live);
    if (current.settings === settings) return live;
    return settings + (current.local && settings && !settings.endsWith('\n') ? '\n' : '') + current.local;
  }
  // Preserve destination-only groups and their positions. Heal owns the generated guard.
  const data = registrations(live ?? '{}');
  let changed = false;
  for (const [event, groups] of Object.entries(registrations(text).hooks)) {
    const entries = Object.hasOwn(data.hooks, event) ? data.hooks[event] : [];
    const known = new Set(entries.flatMap(hookIdentities));
    for (const group of groups) {
      const identities = hookIdentities(group);
      const hooks = group.hooks.filter((hook, index) => {
        const id = identities[index];
        if (isGuardHook(hook) || known.has(id)) return false;
        known.add(id);
        return true;
      });
      if (!hooks.length) continue;
      entries.push({ ...group, hooks });
      changed = true;
    }
    if (entries.length) data.hooks = { ...data.hooks, [event]: entries };
  }
  return live !== null && !changed ? live : JSON.stringify(data, null, 2) + '\n';
}
