// Codex owns approvals and Desktop MCP registration on each machine, and agenv the address and key of its hook server there. Apply
// the same filter on load so an older snapshot cannot supply either.
import { digest } from '../canonical.mjs';
import { isGuardHook } from '../hooks/window-guard-install.mjs';
import { isRetiredMarketplace, isRetiredPlugin } from '../retired-plugins.mjs';

export const CODEX_CONFIG = 'configs/codex/config.toml';
export const CODEX_HOOKS = 'configs/codex/hooks.json';

export function* tomlLines(text) {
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

const nodeReplTable = /^\s*\[\s*(?:"mcp_servers"|'mcp_servers'|mcp_servers)\s*\.\s*(?:"node_repl"|'node_repl'|node_repl)\s*([.\]])/;
const desktopCommand = /^\s*(?:"command"|'command'|command)\s*=\s*(["'])[^"\r\n]*\/WindowsApps\/OpenAI\.Codex_[^"'\/\r\n]+\/app\/resources\/cua_node\/bin\/node_repl\.exe\1[ \t]*(?:#.*)?\s*$/i;
const pluginTable = /^\s*\[\s*["']?(plugins|marketplaces)["']?\s*\.\s*(?:"([^"]+)"|'([^']+)'|([\w-]+))\s*[.\]]/;
const pluginTableOf = (line) => { const m = pluginTable.exec(line); return m && { kind: m[1], name: m[2] ?? m[3] ?? m[4] }; };
const notifyKey = /^\s*(?:"notify"|'notify'|notify)\s*=/;
const desktopNotify = /^\s*(?:"notify"|'notify'|notify)\s*=\s*\[\s*(["'])[^"\r\n]*\/WindowsApps\/OpenAI\.Codex_[^"'\/\r\n]+\/app\/resources\/cua_node\/bin\/node_modules\/@oai\/sky\/bin\/windows\/codex-computer-use\.exe\1/i;

// Keep local tables verbatim. Inspect the Desktop launcher before assigning its
// whole table family to the machine, including env tables before the launcher.
function tables(text) {
  const tokens = [...tomlLines(text)];
  const firstTable = tokens.findIndex(({ header }) => header);
  const notifyStart = tokens.findIndex(({ line, syntax }, i) =>
    (firstTable < 0 || i < firstTable) && syntax && notifyKey.test(line));
  const nextLine = tokens.findIndex(({ syntax }, i) => i > notifyStart && syntax);
  const notifyEnd = nextLine < 0 ? tokens.length : nextLine;
  const notifyText = notifyStart < 0 ? '' : tokens.slice(notifyStart, notifyEnd).map(({ line }) => line).join('');
  const pluginIds = tokens.flatMap(({ line, header }) => { const t = header && pluginTableOf(line); return t?.kind === 'plugins' ? [t.name] : []; });
  // A table that turns a retired plugin on, or names the marketplace only it came from, never travels.
  const isRetired = (line) => { const t = pluginTableOf(line); return t !== null && (t.kind === 'plugins' ? isRetiredPlugin(t.name) : isRetiredMarketplace(t.name, pluginIds)); };
  const notify = desktopNotify.test(notifyText.replace(/[\\/]+/g, '/')) ? notifyText : '';
  let section = 'settings';
  let replBase = false;
  let hasNodeRepl = false;
  let isDesktop = false;
  const lines = tokens.map(({ line, syntax, header }, i) => {
    if (notify && i >= notifyStart && i < notifyEnd) return { line, section: 'notify' };
    if (header) {
      const repl = nodeReplTable.exec(line);
      replBase = repl?.[1] === ']';
      if (repl) hasNodeRepl = true;
      section = repl ? 'repl' : isRetired(line) ? 'retired'
        : /^\s*\[\s*(?:["']?projects["']?|["']?hooks["']?\s*\.\s*["']?state["']?|["']?mcp_servers["']?\s*\.\s*["']?agenv_hooks["']?)\s*[.\]]/.test(line)
          ? 'local' : 'settings';
    } else if (syntax && replBase && desktopCommand.test(line.replace(/[\\/]+/g, '/'))) {
      isDesktop = true;
    }
    return { line, section };
  });
  let settings = '';
  let local = '';
  let desktop = '';
  for (const { line, section } of lines) {
    if (section === 'local') local += line;
    else if (section === 'repl' && isDesktop) desktop += line;
    else if (section !== 'notify' && section !== 'retired') settings += line;
  }
  if (/\b(?:trusted_hash|trust_level)["']?\s*=/.test(settings)) throw new Error('cannot safely separate local decisions in Codex config.toml');
  return { settings, local, desktop, notify, portableRepl: hasNodeRepl && !isDesktop, portableNotify: Boolean(notifyText && !notify) };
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
    const { settings, portableRepl, portableNotify } = tables(text);
    if (live === null) return settings;
    const current = tables(live);
    if (current.settings === settings && !(portableRepl && current.desktop)) return live;
    const local = portableRepl ? [current.local] : [current.local, current.desktop];
    const parts = [portableNotify ? '' : current.notify, settings, ...local];
    return parts.filter(Boolean).reduce((body, part) => body + (body && !body.endsWith('\n') ? '\n' : '') + part, '');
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
