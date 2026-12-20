#!/usr/bin/env node
// Brings the task copies under ~/.local/share/show-me-the-env to this package's scripts when npm installs or updates the package
// globally (package.json postinstall). The hidden tasks (agenv-runner-skills, agenv-skill-links, agenv-omo-shims, agenv-ignored-sync)
// run copies their repair scripts install there, so a half-edited checkout never runs; a release reached those copies only when a
// person ran the repair again, and 0.123.1 left agenv-runner-skills on the earlier runner-skills.mjs (2026-12-12). A file there that
// carries the name of a script in this package is that script's copy: it is rewritten when its bytes differ, through a file beside it
// moved over it so a task starting meanwhile reads one whole version. A matching copy is left as it is, and a copy no task installed
// is never added, since the repair scripts decide what a machine runs. A local install (a checkout's npm install, a project
// depending on the package) changes nothing, since its scripts may be mid-edit. Exit 0, or 1 naming the copy it could not write.
import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (process.env.npm_config_global !== 'true') process.exit(0);
const app = path.resolve(import.meta.dirname, '..');
const manifest = JSON.parse(readFileSync(path.join(app, 'manifest.json'), 'utf8'));
const installed = path.dirname(manifest.tasks.runnerSkills.runner.replace('{HOME}', os.homedir()));
const scripts = path.join(app, 'scripts');
const entries = existsSync(installed) ? readdirSync(installed, { withFileTypes: true }) : [];
const names = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
// The resolver is needed before any importing module is replaced, including on upgrade from a release
// whose task copies had no import for it.
const roots = names.has('runner-skills.mjs') || names.has('ignored-sync.mjs') || names.has('skill-sources.mjs') ? ['runner-roots.mjs'] : [];
for (const name of new Set([...roots, ...names])) {
  const source = path.join(scripts, name), copy = path.join(installed, name);
  if (!existsSync(source) || (existsSync(copy) && readFileSync(source).equals(readFileSync(copy)))) continue;
  const next = copy + '.next-' + process.pid;
  try {
    copyFileSync(source, next);
    renameSync(next, copy);
  } catch (e) {
    rmSync(next, { force: true });
    console.error('agenv: the task copy ' + copy + ' still differs from ' + source + ': ' + e.message + '; run the repair script of the task that runs it');
    process.exit(1);
  }
  console.log('agenv: the task copy ' + copy + ' now matches this release');
}


if (process.platform === 'win32') {
  const { refreshDesktopLauncherLinks } = await import('../src/desktop-launchers.mjs');
  for (const destination of await refreshDesktopLauncherLinks({ applicationRoot: app, home: os.homedir(), platform: process.platform, env: process.env })) {
    console.log('agenv: linked ' + destination + ' to this release');
  }
}
