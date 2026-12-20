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
