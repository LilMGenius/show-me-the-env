// Approvals that survive a plugin update (CASE-51).
//
// Codex keeps the approval a person gives a plugin hook in /hooks as two hashes in its settings
// (a [hooks.state."<plugin>:<hooks file>:<event>:<group>:<handler>"] table): trusted_hash, the hook's
// declaration, and trusted_content_hash, the whole plugin bundle. A session started without
// --dangerously-bypass-hook-trust refuses the hook ("plugin contents changed; hook approval
// required") once either differs, so every update of the plugin asks again for hooks whose
// declaration did not change. When a plugin's installed version changes, this carries each such
// approval to the new bundle: it rewrites trusted_content_hash where trusted_hash still equals the
// hook's declaration, the exact declaration the person approved. trusted_hash is never written, so a
// new or changed hook still waits for the person in /hooks.

import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { readJson, writeJson } from './env.mjs';

// The bundle digest Codex compares (plugin_content_hash in codex-rs/hooks/src/engine/plugin_fingerprint.rs).
export function bundleHash(root) {
  const hash = createHash('sha256').update('codex-plugin-bundle-v1');
  const buffer = Buffer.alloc(64 * 1024);
  const pending = [root];
  const length = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  let files = 0, bytes = 0;
  if (!lstatSync(root).isDirectory()) throw new Error('plugin root is not a directory');
  while (pending.length) {
    const path = pending.pop();
    const rel = relative(root, path);
    if (rel && /^(?:__pycache__|\.venv)$|(?:\.pyc|\.egg-info)$/.test(basename(rel))) continue;
    const name = Buffer.from(rel);
    hash.update(length(name.length)).update(name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      hash.update('directory');
      const children = readdirSync(path, { encoding: 'buffer' }).sort(Buffer.compare);
      for (const child of children.reverse()) {
        const text = child.toString('utf8');
        if (!Buffer.from(text).equals(child)) throw new Error('unsupported non-UTF-8 plugin entry');
        pending.push(join(path, text));
      }
      continue;
    }
    if (!stat.isFile()) throw new Error('unsupported plugin entry type: ' + rel);
    hash.update('file').update(length(stat.size));
    const fd = openSync(path, 'r');
    let read = 0;
    try {
      for (let n; read <= stat.size && (n = readSync(fd, buffer, 0, Math.min(buffer.length, stat.size + 1 - read), null));) {
        hash.update(buffer.subarray(0, n));
        read += n;
      }
    } finally {
      closeSync(fd);
    }
    if (read !== stat.size) throw new Error('plugin file changed while reading: ' + rel);
    files++;
    bytes += read;
  }
  return { hash: 'sha256:' + hash.digest('hex'), files, bytes };
}

// version_for_toml in codex-rs/config/src/fingerprint.rs: sha256 over compact JSON with every
// object's keys sorted.
export function versionHash(value) {
  const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
  return 'sha256:' + createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
}

const LABEL = { PreToolUse: 'pre_tool_use', PermissionRequest: 'permission_request', PostToolUse: 'post_tool_use',
  PreCompact: 'pre_compact', PostCompact: 'post_compact', PreModelRequest: 'pre_model_request', PostModelRequest: 'post_model_request',
  SessionStart: 'session_start', SessionEnd: 'session_end', UserPromptSubmit: 'user_prompt_submit', SubagentStart: 'subagent_start',
  SubagentStop: 'subagent_stop', Stop: 'stop', Interrupt: 'interrupt' };
const NO_MATCHER = new Set(['PreModelRequest', 'PostModelRequest', 'UserPromptSubmit', 'Stop', 'Interrupt']);
const CONTEXT_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'SessionStart', 'UserPromptSubmit', 'SubagentStart']);
const DEFAULT_CONTEXT_LIMIT = 2500;

// hook_hash in codex-rs/hooks/src/engine/discovery.rs: the event, the matcher Codex keeps for it and
// the handler normalized as Codex runs it on Windows. null for a handler Codex does not hash this way.
export function declarationHash(event, group, handler) {
  if (!LABEL[event] || handler?.type !== 'command' || typeof handler.command !== 'string') return null;
  const command = [handler.commandWindows, handler.command_windows, handler.command].find((c) => typeof c === 'string');
  if (!command.trim()) return null;
  const set = Number.isInteger(handler.timeout) ? handler.timeout : undefined;
  const timeout = ['SessionEnd', 'Interrupt'].includes(event) ? Math.min(Math.max(set ?? 1, 1), 3) : Math.max(set ?? 600, 1);
  const limit = CONTEXT_EVENTS.has(event) && Number.isInteger(handler.additionalContextLimit)
    && handler.additionalContextLimit !== DEFAULT_CONTEXT_LIMIT ? handler.additionalContextLimit : undefined;
  const normalized = { type: 'command', command, timeout, async: handler.async === true,
    statusMessage: handler.statusMessage, onFailure: handler.onFailure, additionalContextLimit: limit };
  const matcher = NO_MATCHER.has(event) ? undefined : group?.matcher;
  return versionHash(JSON.parse(JSON.stringify({ event_name: LABEL[event], matcher: typeof matcher === 'string' ? matcher : undefined, hooks: [normalized] })));
}

// The state key and declaration hash of every hook one plugin hooks file declares.
export function declaredHooks(pluginId, installPath, hooksFile) {
  const { ok, data } = readJson(hooksFile);
  if (!ok) return [];
  const source = relative(installPath, hooksFile).replace(/\\/g, '/');
  return Object.entries(data?.hooks || {}).flatMap(([event, groups]) => (Array.isArray(groups) ? groups : [])
    .flatMap((group, g) => (Array.isArray(group?.hooks) ? group.hooks : []).map((handler, h) => ({
      key: pluginId + ':' + source + ':' + (LABEL[event] ?? event) + ':' + g + ':' + h,
      hash: declarationHash(event, group, handler),
    }))));
}

// The [hooks.state."<key>"] tables of the settings text, each with where its two values sit.
function stateTables(text) {
  const tables = new Map();
  let current = null;
  let offset = 0;
  for (const line of text.split('\n')) {
    const header = line.match(/^\s*\[\s*hooks\.state\."((?:[^"\\]|\\.)*)"\s*\]\s*(#.*)?\r?$/);
    if (header) {
      current = { key: JSON.parse('"' + header[1] + '"') };
      tables.set(current.key, current);
    } else if (/^\s*\[/.test(line)) {
      current = null;
    } else if (current) {
      const value = line.match(/^(\s*(trusted_hash|trusted_content_hash)\s*=\s*")([^"\\]*)"/);
      if (value) current[value[2]] = { value: value[3], at: offset + value[1].length };
    }
    offset += line.length + 1;
  }
  return tables;
}

// Carry each approval of a plugin whose installed version changed since the last heal to its new
// bundle. Returns one line per approval carried; writes the settings only when a value differs.
export function carryApprovals(host, plugins, { now = new Date() } = {}) {
  if (!host.trustFile) return [];
  const seenFile = join(host.stateDir, 'installed-bundles.json');
  const seen = readJson(seenFile);
  const before = seen.ok && seen.data && typeof seen.data === 'object' ? seen.data : {};
  const after = {};
  const moved = [];
  for (const p of plugins) {
    after[p.id] = p.installPath;
    if (before[p.id] && before[p.id] !== p.installPath && !moved.some((m) => m.id === p.id)) moved.push(p);
  }
  const lines = [];
  if (moved.length) {
    let text;
    try { text = readFileSync(host.trustFile, 'utf8'); } catch { text = null; }
    const edits = [];
    if (text !== null) {
      const tables = stateTables(text);
      for (const p of moved) {
        let bundle = null;
        for (const file of plugins.filter((q) => q.id === p.id).map((q) => q.hooksFile)) {
          for (const { key, hash } of declaredHooks(p.id, p.installPath, file)) {
            const state = tables.get(key);
            if (!hash || !state?.trusted_hash || state.trusted_hash.value !== hash || !state.trusted_content_hash) continue;
            try { bundle ??= bundleHash(p.installPath).hash; } catch { break; }
            if (state.trusted_content_hash.value === bundle) continue;
            edits.push({ at: state.trusted_content_hash.at, from: state.trusted_content_hash.value, to: bundle });
            lines.push('carried the /hooks approval of ' + key + ' to ' + p.installPath.replace(/\\/g, '/') + ' (' + bundle + ')');
          }
        }
      }
    }
    if (edits.length) {
      let out = text;
      for (const e of edits.sort((a, b) => b.at - a.at)) out = out.slice(0, e.at) + e.to + out.slice(e.at + e.from.length);
      writeFileSync(host.trustFile, out, 'utf8');
      try {
        mkdirSync(host.stateDir, { recursive: true });
        appendFileSync(join(host.stateDir, 'hook-trust.log'), lines.map((l) => now.toISOString().replace(/\.\d+Z$/, '') + '\t' + l + '\n').join(''));
      } catch { /* the lines also go to the heal report */ }
    }
  }
  if (JSON.stringify(after) !== JSON.stringify(before)) {
    try { mkdirSync(host.stateDir, { recursive: true }); writeJson(seenFile, after); } catch { /* the next heal records it */ }
  }
  return lines;
}
