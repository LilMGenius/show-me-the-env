#!/usr/bin/env node
// Read an installed bundle using Codex's plugin-bundle-v1 byte format.
// https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/hooks/src/engine/plugin_fingerprint.rs
// src/hooks/trust.mjs owns the digest, which heal also writes (CASE-51).
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { bundleHash } from '../src/hooks/trust.mjs';

function measure(root) {
  const started = performance.now();
  const { hash, files, bytes } = bundleHash(root);
  return { root, files, bytes, elapsedMs: Math.round(performance.now() - started), contentHash: hash };
}

const roots = process.argv.slice(2);
if (!roots.length) {
  console.error('Usage: node scripts/measure-codex-hook-bundle.mjs <installed-plugin-root> [...]');
  process.exitCode = 2;
}
for (const path of roots) {
  try {
    console.log(JSON.stringify(measure(resolve(path))));
  } catch (error) {
    console.error(JSON.stringify({ root: resolve(path), error: error.message }));
    process.exitCode = 1;
  }
}
