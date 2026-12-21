import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { checkout, discoveryWorld, github, RUNNER_SKILLS } from './fixtures/skill-discovery.mjs';

function skill(directory, name) {
  const folder = directory;
  mkdirSync(folder, { recursive: true });
  writeFileSync(`${folder}/SKILL.md`, `---\nname: ${name}\ndescription: fixture skill\n---\n`);
  return folder;
}

function run(w, root, args, env = w.env) {
  return spawnSync(process.execPath, [RUNNER_SKILLS, '--host', 'local', '--root', root.replaceAll('\\', '/'), '--data-root', w.dataRoot, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 120_000, env,
  });
}

test('discovery adds plugin skills only to the named SSH alias and leaves partial CLI plans alone', (t) => {
  const w = discoveryWorld(t);
  const discover = { roots: ['{HOME}/Desktop'], owners: ['ExampleOrg'] };
  const runners = { root: 'D:/{HOST}', hosts: ['user@lab-a', 'lab-b'], plugins: ['kit/shared'],
    pluginsByHost: { 'lab-a': ['kit/shared', 'kit/first', 'kit/second'] } };
  for (const name of ['shared', 'first', 'second']) skill(`${w.home}/.codex/plugins/cache/demo/kit/1.0/skills/${name}`, name);
  w.profile({ discover, runners });
  const dry = (...args) => spawnSync(process.execPath, [RUNNER_SKILLS, '--data-root', w.dataRoot,
    '--host', 'user@lab-a', '--host', 'lab-b', '--dry-run', ...args], { encoding: 'utf8', windowsHide: true, env: w.env });
  const all = dry('--plugin', 'kit/shared');
  assert.equal(all.status, 0, all.stdout + all.stderr);
  assert.match(all.stdout, /dry run: would sync 3 skills to user@lab-a:D:\/lab-a .*kit:first@1\.0.*kit:second@1\.0/);
  assert.match(all.stdout, /dry run: would sync 1 skills to lab-b:D:\/lab-b .*kit:shared@1\.0\r?\n/);
  const partial = dry('--plugin', 'kit/first');
  assert.equal(partial.status, 0, partial.stdout + partial.stderr);
  assert.doesNotMatch(partial.stdout, /kit:second|kit:shared/);
  assert.equal(dry('--plugin', 'kit/first/trailing').status, 2);
  w.profile({ discover, runners: { ...runners, pluginsByHost: { 'lab-a': ['kit/missing'] } } });
  const missing = dry('--plugin', 'kit/shared');
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assert.match(missing.stdout, /user@lab-a:D:\/lab-a .*kit:missing \(not in the plugin cache here\)/);
  w.profile({ discover, runners: { ...runners, pluginsByHost: { 'lab-a': ['other/shared'] } } });
  assert.equal(dry('--plugin', 'kit/shared').status, 2);
  w.profile({ discover, runners: { ...runners, pluginsByHost: { 'lab-a': 'kit/first' } } });
  assert.equal(dry('--plugin', 'kit/shared').status, 2);
});

test('a missing cache entry keeps its installed skill and does not block other plugin links', (t) => {
  if (process.platform !== 'win32') { t.skip('runner sync writes Windows junctions through PowerShell'); return; }
  const w = discoveryWorld(t);
  const root = `${w.root}/runner`;
  const existing = skill(`${root}/skill-src/_plugins/kit-1.0/kept`, 'kept');
  mkdirSync(w.targets[0], { recursive: true });
  symlinkSync(existing, `${w.targets[0]}/kept`, 'junction');
  const sync = (name, extra) => {
    skill(`${w.home}/.codex/plugins/cache/demo/kit/2.0/skills/${name}`, name);
    w.profile({ discover: { roots: ['{HOME}/Desktop'], owners: ['ExampleOrg'] },
      runners: { hosts: ['local'], root, plugins: ['kit/kept'], pluginsByHost: { local: [`kit/${name}`, ...extra] } } });
    return run(w, root, ['--plugin', 'kit/kept']);
  };
  const first = sync('added', []);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(w.resolved('kept')[0], w.real(existing));
  assert.equal(w.resolved('added')[0], w.real(`${root}/skill-src/_plugins/kit-2.0/added`));
  const next = sync('second', ['kit/added', 'kit/absent']);
  assert.equal(next.status, 1, next.stdout + next.stderr);
  assert.match(next.stdout, /FAIL ~\/.agents\/skills .*missing absent\r?\n/);
  assert.equal(w.resolved('kept')[0], w.real(existing));
  assert.equal(w.resolved('second')[0], w.real(`${root}/skill-src/_plugins/kit-2.0/second`));
});

test('the authoritative selection keeps the host mirror until removed, partial runs preserve it', (t) => {
  if (process.platform !== 'win32') { t.skip('runner sync writes Windows junctions through PowerShell'); return; }
  const w = discoveryWorld(t);
  const root = `${w.root}/runner`;
  const profile = (pluginsByHost) => w.profile({ discover: { roots: ['{HOME}/Desktop'], owners: ['ExampleOrg'] },
    runners: { hosts: ['local'], root, plugins: [], pluginsByHost } });
  skill(`${w.home}/.codex/plugins/cache/demo/kit/1.0/skills/extra`, 'extra');
  mkdirSync(w.targets[0], { recursive: true });
  const mirror = `${root}/skill-src/_plugins/kit-1.0/extra`;
  profile({ local: ['kit/extra'] });
  for (let pass = 0; pass < 2; pass++) {
    const result = run(w, root, []);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(w.resolved('extra')[0], w.real(mirror));
    assert.doesNotMatch(result.stdout, /retired obsolete plugin skill junction extra/);
  }
  profile({});
  const partial = run(w, root, ['--no-sources']);
  assert.equal(partial.status, 0, partial.stdout + partial.stderr);
  assert.equal(w.resolved('extra')[0], w.real(mirror));
  const retired = run(w, root, []);
  assert.equal(retired.status, 0, retired.stdout + retired.stderr);
  assert.equal(w.resolved('extra')[0], null);
  assert.ok(existsSync(`${mirror}/SKILL.md`));
});

test('profile discovery replaces obsolete plugin junctions and keeps active mirrors and lookalikes', (t) => {
  if (process.platform !== 'win32') { t.skip('runner sync writes Windows junctions through PowerShell'); return; }
  const w = discoveryWorld(t);
  const sourceUrl = github('ExampleOrg', 'runner-kit');
  const repo = checkout(w.desktop, 'runner-kit', { origin: sourceUrl, skills: ['retired'] });
  w.gh({ 'ExampleOrg/runner-kit': {} });
  const main = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const sourceGit = `${w.root}/runner-kit.git`;
  execFileSync('git', ['clone', '--bare', repo, sourceGit], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['--git-dir', sourceGit, 'update-ref', 'refs/heads/main', main], { stdio: 'ignore', windowsHide: true });
  const rewrittenEnv = {
    ...w.env,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${pathToFileURL(sourceGit).href}.insteadOf`,
    GIT_CONFIG_VALUE_0: sourceUrl,
  };

  const pluginSkill = skill(`${w.home}/.codex/plugins/cache/sisyphuslabs/omo/5.2.0/skills/programming`, 'programming');
  const root = `${w.root}/runner`;
  const pluginRoot = `${root}/skill-src/_plugins`;
  const oldRetired = skill(`${pluginRoot}/retired-pack-1.0.0/retired`, 'retired');
  const oldOrphan = skill(`${pluginRoot}/retired-pack-1.0.0/orphan`, 'orphan');
  const oldProgramming = skill(`${pluginRoot}/omo-5.1.0/programming`, 'programming');
  const skillsHome = `${w.home}/.agents/skills`;
  mkdirSync(skillsHome, { recursive: true });
  const retiredLink = `${skillsHome}/retired`;
  const orphanLink = `${skillsHome}/orphan`;
  const programmingLink = `${skillsHome}/programming`;
  symlinkSync(oldRetired, retiredLink, 'junction');
  symlinkSync(oldOrphan, orphanLink, 'junction');
  symlinkSync(oldProgramming, programmingLink, 'junction');

  const elsewhere = skill(`${w.root}/elsewhere/_plugins/retired-pack-1.0.0/foreign`, 'foreign');
  const foreignLink = `${skillsHome}/foreign`;
  symlinkSync(elsewhere, foreignLink, 'junction');
  const manual = skill(`${skillsHome}/manual`, 'manual');

  w.profile({
    discover: { roots: ['{HOME}/Desktop'], owners: ['ExampleOrg'] },
    runners: { root, hosts: ['local'], plugins: ['omo/programming'] },
  });
  const result = run(w, root, ['--plugin', 'omo/programming'], rewrittenEnv);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(existsSync(retiredLink), true, result.stdout + result.stderr + 'the repository source must leave a usable link');
  assert.equal(realpathSync.native(retiredLink), realpathSync.native(`${root}/skill-src/runner-kit/skills/retired`), result.stdout + result.stderr + 'the repository source replaces the obsolete plugin junction');
  assert.equal(existsSync(orphanLink), false, 'an obsolete plugin junction with no repository replacement is removed');
  assert.equal(realpathSync.native(programmingLink), realpathSync.native(`${pluginRoot}/omo-5.2.0/programming`), 'the explicitly requested current plugin mirror remains linked');
  assert.equal(realpathSync.native(foreignLink), realpathSync.native(elsewhere), 'a similarly shaped target outside this runner mirror is preserved');
  assert.equal(readFileSync(`${manual}/SKILL.md`, 'utf8').includes('name: manual'), true, 'a real directory remains untouched');
  assert.equal(existsSync(`${oldRetired}/SKILL.md`), true, 'the old copied payload is retained for a separate safe cleanup decision');
  assert.equal(existsSync(pluginSkill), true);
});

test('partial no-sources invocation does not retire an obsolete plugin junction', (t) => {
  if (process.platform !== 'win32') { t.skip('runner sync writes Windows junctions through PowerShell'); return; }
  const w = discoveryWorld(t);
  const root = `${w.root}/partial-runner`;
  const old = skill(`${root}/skill-src/_plugins/old-pack-1.0.0/retired`, 'retired');
  const skillsHome = `${w.home}/.agents/skills`;
  mkdirSync(skillsHome, { recursive: true });
  const link = `${skillsHome}/retired`;
  symlinkSync(old, link, 'junction');
  w.profile({
    discover: { roots: ['{HOME}/Desktop'], owners: ['ExampleOrg'] },
    runners: { root, hosts: ['local'], plugins: [] },
  });
  const result = run(w, root, ['--no-sources']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(realpathSync.native(link), realpathSync.native(old), 'a partial invocation preserves the existing link');
});

test('explicit source invocation does not retire plugin junctions outside its source scope', (t) => {
  if (process.platform !== 'win32') { t.skip('runner sync writes Windows junctions through PowerShell'); return; }
  const w = discoveryWorld(t);
  const repo = checkout(w.desktop, 'runner-kit', { origin: github('ExampleOrg', 'runner-kit'), skills: ['source-skill'] });
  const root = `${w.root}/explicit-source-runner`;
  const old = skill(`${root}/skill-src/_plugins/old-pack-1.0.0/retired`, 'retired');
  const skillsHome = `${w.home}/.agents/skills`;
  mkdirSync(skillsHome, { recursive: true });
  const link = `${skillsHome}/retired`;
  symlinkSync(old, link, 'junction');
  w.profile({
    discover: { roots: ['{HOME}/Desktop'], owners: ['ExampleOrg'] },
    runners: { root, hosts: ['local'], plugins: [] },
  });
  const result = run(w, root, ['--source', `${repo}/skills`]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(realpathSync.native(link), realpathSync.native(old), 'the explicitly scoped run leaves unrelated plugin mirrors alone');
  assert.equal(realpathSync.native(`${skillsHome}/source-skill`), realpathSync.native(`${root}/skill-src/runner-kit/skills/source-skill`));
});
