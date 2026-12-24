// The two hashes a person's approval of a Codex hook records, computed as Codex 0.180.0 computes them, so agenv can hold a
// plugin hook it starts to the same approval. This module only reads: an approval is a person's act in /hooks, and a tool
// that could write one could approve itself (CASE-33).
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

export const eventLabel = (event) => event.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
const HAS_NO_MATCHER = new Set(['UserPromptSubmit', 'Stop', 'Interrupt']);
const DEFAULT_CONTEXT_LIMIT = 2500;

export function hookTimeout(event, timeout) {
  if (event === 'SessionEnd' || event === 'Interrupt') return Math.min(Math.max(timeout ?? 1, 1), 3);
  return Math.max(timeout ?? 600, 1);
}

const sorted = (value) => {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
};

// hook_hash in codex-rs/hooks/src/engine/discovery.rs, over the Windows command as that function normalizes it.
export function declarationHash(event, matcher, hook) {
  const identity = {
    type: hook.type,
    command: hook.commandWindows ?? hook.command_windows ?? hook.command,
    timeout: hookTimeout(event, hook.timeout),
    async: hook.async ?? false,
  };
  if (hook.statusMessage !== undefined) identity.statusMessage = hook.statusMessage;
  if (hook.onFailure) identity.onFailure = hook.onFailure;
  if (hook.includeWorkspaceRoots) identity.includeWorkspaceRoots = true;
  if (hook.additionalContextLimit !== undefined && hook.additionalContextLimit !== DEFAULT_CONTEXT_LIMIT) identity.additionalContextLimit = hook.additionalContextLimit;
  const group = { event_name: eventLabel(event), hooks: [identity] };
  if (typeof matcher === 'string' && !HAS_NO_MATCHER.has(event)) group.matcher = matcher;
  return 'sha256:' + createHash('sha256').update(JSON.stringify(sorted(group))).digest('hex');
}

const isGenerated = (name) => name === '__pycache__' || name === '.venv' || name.endsWith('.pyc') || name.endsWith('.egg-info');
const length = (n) => { const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(n)); return bytes; };

// plugin_content_hash in codex-rs/hooks/src/engine/plugin_fingerprint.rs. It reads every file of the plugin.
export function contentHash(root) {
  const hash = createHash('sha256').update('codex-plugin-bundle-v1');
  const pending = [root];
  while (pending.length) {
    const path = pending.pop();
    const name = relative(root, path);
    if (name && isGenerated(basename(name))) continue;
    const bytes = Buffer.from(name);
    hash.update(length(bytes.length)).update(bytes);
    const info = lstatSync(path);
    if (info.isDirectory()) {
      hash.update('directory');
      const names = readdirSync(path).map((entry) => Buffer.from(entry)).sort(Buffer.compare).map(String);
      for (const entry of names.reverse()) pending.push(join(path, entry));
    } else if (info.isFile()) {
      const body = readFileSync(path);
      hash.update('file').update(length(body.length)).update(body);
    } else throw new Error('unsupported plugin entry type: ' + path);
  }
  return 'sha256:' + hash.digest('hex');
}

// Every [hooks.state."<key>"] table of a config.toml, whichever way its key is quoted.
export function readApprovals(toml) {
  const approvals = new Map();
  let current;
  for (const line of toml.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) {
      const header = line.match(/^\s*\[hooks\.state\.(?:("(?:[^"\\]|\\.)*")|'([^']*)')\]/);
      current = header ? {} : undefined;
      if (header) approvals.set(header[2] ?? JSON.parse(header[1]), current);
      continue;
    }
    const entry = current && line.match(/^\s*(enabled|trusted_hash|trusted_content_hash)\s*=\s*(true|false|"[^"]*")/);
    if (entry) current[entry[1]] = JSON.parse(entry[2]);
  }
  return approvals;
}
