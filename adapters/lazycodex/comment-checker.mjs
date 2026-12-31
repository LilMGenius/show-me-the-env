import { accessSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { sha256 } from '../../src/canonical.mjs';
import { acquire } from '../../src/locks.mjs';
import { npmScriptFlags } from '../../src/npm-install.mjs';
import { run } from '../../src/runtime.mjs';
import { runArgv } from '../../src/lifecycle-apply.mjs';

const PACKAGE = '@code-yeongyu/comment-checker';
const componentAt = (root) => path.join(root, 'components', 'comment-checker');
// <Codex home>/plugins/cache/<marketplace>/<plugin>/<version>. The hook's own module lookup climbs from its file to the Codex home,
// so a checker kept there is found by every version of the plugin. Inside the plugin it would change the files a person approved,
// and Codex then refuses all of the plugin's hooks (measured 2026-12-25, when an install at 14:52 stopped 22 of them).
const codexHomeOf = (root) => path.resolve(root, '..', '..', '..', '..', '..');
const shelfAt = (root) => path.join(codexHomeOf(root), 'node_modules', '@code-yeongyu');
const lockedAt = (root) => { const file = path.join(root, 'package-lock.json'); return existsSync(file) ? readJson(file).packages?.['node_modules/' + PACKAGE]?.version : undefined; };
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

function resolve(from, spec) {
  try {
    const file = createRequire(from).resolve(spec);
    return existsSync(file) ? file : null; // require.resolve caches successes across a rollback
  }
  catch (error) {
    if (error.code === 'MODULE_NOT_FOUND' || error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') return null;
    throw error;
  }
}

function executableAt(ctx, manifest) {
  const platform = (ctx.platform ?? process.platform) + '-' + (ctx.arch ?? process.arch);
  const platformManifest = resolve(manifest, PACKAGE + '-' + platform + '/package.json');
  const file = platform.startsWith('win32-') ? 'comment-checker.exe' : 'comment-checker';
  const dir = path.dirname(manifest);
  const candidates = [
    ...(platformManifest ? [path.join(path.dirname(platformManifest), 'bin', file)] : []),
    path.join(dir, 'vendor', platform, file),
    path.join(dir, 'bin', file),
  ];
  for (const candidate of candidates) {
    try {
      const stat = statSync(candidate);
      if (!stat.isFile() || stat.size === 0) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error;
    }
  }
  return null;
}

// Resolve from the actual hook, as LazyCodex's runner does. A global shim cannot satisfy it.
export function commentChecker(ctx, root) {
  const component = componentAt(root);
  if (!existsSync(component)) return {}; // older marketplace releases did not ship it
  const hook = path.join(component, 'dist', 'cli.js');
  const issue = (detail) => ({ issue: 'LazyCodex comment-checker ' + detail + ' at ' + component });
  if (!existsSync(hook)) return issue('hook entry is missing');
  const manifest = resolve(hook, PACKAGE + '/package.json');
  if (!manifest) return issue('cannot resolve ' + PACKAGE);
  const [kept, locked] = [readJson(manifest).version, lockedAt(root)];
  if (locked && kept !== locked && path.dirname(manifest).startsWith(shelfAt(root))) return issue('is ' + kept + ' while this release locks ' + locked);
  const binary = executableAt(ctx, manifest);
  return binary ? { binary } : issue('native executable is missing, empty or not executable');
}

async function probe(ctx, executable) {
  const before = sha256(readFileSync(executable));
  const result = await (ctx.run ?? run)({ executable, args: ['--help'], env: ctx.env, timeoutMs: 60_000 });
  if (result.status !== 'satisfied') throw new Error('LazyCodex comment-checker executable failed its consumer probe: ' + (result.stderr.text.trim() || result.error || result.exit));
  if (sha256(readFileSync(executable)) !== before) throw new Error('LazyCodex comment-checker executable changed during its consumer probe');
}

export async function repairCommentChecker(ctx, root, { official, execute = runArgv } = {}) {
  const state = commentChecker(ctx, root);
  if (!state.issue) {
    if (state.binary) await probe(ctx, state.binary);
    return false;
  }
  if (!official) throw new Error(state.issue + '; scoped repair requires the official LazyCodex marketplace');
  const component = componentAt(root);
  if (!existsSync(path.join(component, 'dist', 'cli.js'))) throw new Error(state.issue + '; restore the plugin from its marketplace');
  const parent = shelfAt(root);
  for (const directory of [root, path.dirname(component), component, path.dirname(parent), parent]) {
    const stat = lstatSync(directory, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error('LazyCodex comment-checker repair requires a real cache directory: ' + directory);
  }
  const read = (file) => {
    try { return readJson(file); }
    catch (error) { throw new Error('LazyCodex comment-checker cannot read ' + file + ': ' + error.message); }
  };
  const upstream = read(path.join(root, 'package.json'));
  const plugin = read(path.join(component, 'package.json'));
  if (!plugin.optionalDependencies?.[PACKAGE]) throw new Error('LazyCodex component does not declare ' + PACKAGE);
  const entry = read(path.join(root, 'package-lock.json')).packages?.['node_modules/' + PACKAGE];
  const version = entry?.version;
  const registryTarball = 'https://registry.npmjs.org/' + PACKAGE + '/-/comment-checker-' + version + '.tgz';
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version ?? '') || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry?.integrity ?? '') || entry.resolved !== registryTarball || entry.hasInstallScript !== true) {
    throw new Error('LazyCodex comment-checker lock must name an exact registry version, SHA-512 integrity and an install script');
  }
  const matches = (spec) => spec === PACKAGE || spec === PACKAGE + '@*' ||
    (spec.startsWith(PACKAGE + '@') && spec.slice(PACKAGE.length + 1).split(/\s*\|\|\s*/).includes(version));
  if (Object.keys({ ...entry.dependencies, ...entry.optionalDependencies, ...entry.peerDependencies }).length) {
    throw new Error('LazyCodex comment-checker lock entry has dependencies outside the supported scoped repair');
  }
  const npm = async (cwd, ...args) => {
    const reply = await execute(['npm', ...args], { ...ctx, cwd });
    if (reply.status !== 'satisfied') throw new Error('LazyCodex comment-checker npm ' + args.join(' ') + ' failed: ' + (reply.stderr.text.trim() || reply.error || reply.exit));
    return reply.stdout.text.trim();
  };
  const manager = await npm(root, '--version');
  const flags = npmScriptFlags(manager);
  const modern = !flags.includes('--ignore-scripts');
  const destination = path.join(parent, 'comment-checker');
  const stage = mkdtempSync(path.join(codexHomeOf(root), '.agenv-comment-checker-'));
  const previous = path.join(stage, 'previous');
  let keepStage = false;
  try {
    const name = 'agenv-comment-checker-repair';
    const dependencies = { [PACKAGE]: version };
    writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ name, private: true, dependencies }));
    writeFileSync(path.join(stage, 'package-lock.json'), JSON.stringify({
      name, lockfileVersion: 3, packages: { '': { name, dependencies }, ['node_modules/' + PACKAGE]: { version, resolved: entry.resolved, integrity: entry.integrity, hasInstallScript: true } },
    }));
    await npm(stage, 'ci', '--prefix', stage, '--global=false', ...flags, ...(modern ? ['--ignore-scripts'] : []), '--no-audit', '--no-fund');
    const installed = path.join(stage, 'node_modules', PACKAGE);
    const manifest = path.join(installed, 'package.json');
    const metadata = read(manifest);
    if (metadata.name !== PACKAGE || metadata.version !== version || !metadata.scripts?.postinstall) {
      throw new Error('LazyCodex comment-checker installed package or postinstall does not match its verified lock');
    }
    if (!executableAt(ctx, manifest)) {
      if (await npm(root, 'config', 'get', 'ignore-scripts') === 'true' ||
        [upstream, plugin].some(({ allowScripts }) => Object.entries(allowScripts ?? {}).some(([spec, allow]) => allow === false && matches(spec)))) {
        throw new Error('LazyCodex comment-checker lifecycle explicitly denied by npm policy');
      }
      if (modern) {
        const allowed = await npm(root, 'config', 'get', 'allow-scripts');
        if (allowed && allowed !== 'undefined' && allowed !== 'null' && !allowed.split(/[\n,]/).some((item) => matches(item.trim()))) {
          throw new Error('LazyCodex comment-checker lifecycle falls outside the configured npm allow-scripts policy');
        }
      }
      // Explicit npm run selects one script from the verified artifact. --ignore-scripts
      // suppresses any pre/post wrapper scripts around it.
      await npm(stage, '--prefix', installed, '--global=false', '--ignore-scripts', 'run', 'postinstall');
      if (!executableAt(ctx, manifest)) throw new Error('LazyCodex comment-checker postinstall did not materialize the native executable');
    }
    mkdirSync(parent, { recursive: true });
    const unlock = await acquire([PACKAGE], { lockRoot: parent });
    try {
      const current = commentChecker(ctx, root);
      if (current.binary) {
        await probe(ctx, current.binary);
        return false;
      }
      if (lstatSync(destination, { throwIfNoEntry: false })) renameSync(destination, previous);
      let published = false;
      try {
        renameSync(installed, destination);
        published = true;
        const after = commentChecker(ctx, root);
        if (!after.binary) throw new Error(after.issue);
        await probe(ctx, after.binary);
      } catch (error) {
        try {
          if (published) renameSync(destination, installed);
          if (lstatSync(previous, { throwIfNoEntry: false })) renameSync(previous, destination);
        } catch (rollback) {
          keepStage = true;
          throw new Error(error.message + '; rollback failed: ' + rollback.message + '; recovery files at ' + stage);
        }
        throw error;
      }
      return true;
    } finally {
      await unlock();
    }
  } finally {
    if (!keepStage) rmSync(stage, { recursive: true, force: true });
  }
}
