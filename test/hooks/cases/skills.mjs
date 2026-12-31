// A skill folder an open session listed, removed or emptied by an installer.
import { existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assert, read, test } from '../harness.mjs';
import { statusOf } from '../staging.mjs';

// A skill folder a live session listed at its start, removed or emptied by
// an installer swapping it, while the same skill is still installed in another
// skills root the host does not read (CASE-37).
const SKILL_ROOTS = { claude: ['.claude/skills'], codex: ['.agents/skills', '.codex/skills'] };
const OTHER_ROOT = { claude: '.agents/skills', codex: '.claude/skills' };
const writeSkill = (dir, name) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: ' + name + '\ndescription: "x"\n---\n');
};
for (const host of ['claude', 'codex']) {
  test('CASE-37: a ' + host + ' skill path an installer removed or emptied is linked to its other install', (sb) => {
    const listed = join(sb.home, SKILL_ROOTS[host][0], 'swapped');
    const other = join(sb.home, OTHER_ROOT[host], 'swapped');
    writeSkill(listed, 'swapped');
    writeSkill(other, 'swapped');
    const emptied = join(sb.home, SKILL_ROOTS[host][0], 'emptied');
    writeSkill(emptied, 'emptied');
    writeSkill(join(sb.home, OTHER_ROOT[host], 'emptied'), 'emptied');
    const removed = join(sb.home, SKILL_ROOTS[host][0], 'removed');
    writeSkill(removed, 'removed');
    sb.run('heal', host, '--announce');

    rmSync(listed, { recursive: true, force: true });
    rmSync(join(emptied, 'SKILL.md'));
    rmSync(removed, { recursive: true, force: true });
    const status = statusOf(sb, host);
    assert(!status.includes('healthy') && status.includes('swapped') && status.includes('emptied'),
      'status must name the missing skill paths and not call the host healthy, got:\n' + status);
    assert(!status.includes('removed'), 'a skill installed nowhere else was removed on purpose, got:\n' + status);

    const healed = sb.run('heal', host, '--changed-only').out;
    assert(healed.includes('swapped'), 'the restore should be reported, got: ' + healed);
    for (const dir of [listed, emptied]) {
      assert(existsSync(join(dir, 'SKILL.md')), 'the session must read SKILL.md again at ' + dir);
      assert(lstatSync(dir).isSymbolicLink(), 'a restored skill path is a link, never a copy: ' + dir);
    }
    assert(!existsSync(removed), 'a skill removed from every root must stay removed');
    rmSync(listed, { recursive: true, force: true });
    assert(existsSync(join(other, 'SKILL.md')), 'removing a restored skill path must not follow its link');
  });
}

test('CASE-37: an expired skill record restores nothing', (sb) => {
  const gone = join(sb.home, '.claude/skills/old').replace(/\\/g, '/');
  writeSkill(join(sb.home, '.agents/skills/old'), 'old');
  mkdirSync(join(sb.home, '.claude/agenv-hooks'), { recursive: true });
  writeFileSync(join(sb.home, '.claude/agenv-hooks/skills.json'),
    JSON.stringify({ [gone]: new Date(Date.now() - 8 * 86400000).toISOString() }));
  sb.run('heal');
  assert(!existsSync(gone), 'an expired record must not be restored');
});

test('CASE-37: an enabled Codex plugin prevents a retired loose skill from coming back', (sb) => {
  const plugin = sb.install('shScript', 'skill-owner', 'codex');
  writeFileSync(join(plugin, '.codex-plugin/plugin.json'), JSON.stringify({ name: 'skill-owner', skills: './skills' }));
  const loose = join(sb.home, '.agents/skills/moved');
  const fallback = join(sb.home, '.claude/skills/moved');
  writeSkill(loose, 'moved');
  writeSkill(fallback, 'moved');
  writeSkill(join(plugin, 'skills/moved'), 'moved');
  sb.run('heal', 'codex');

  rmSync(loose, { recursive: true });
  assert(!statusOf(sb, 'codex').includes('moved'), 'the skill is already available from the enabled plugin');
  sb.run('heal', 'codex', '--changed-only');
  assert(!existsSync(loose), 'the retired loose path must stay absent');
  const records = JSON.parse(read(join(sb.home, '.codex/agenv-hooks/skills.json')));
  assert(!Object.keys(records).some((key) => key.endsWith('/.agents/skills/moved')),
    'the retired path must not need another catalogue read on every prompt');
  assert(existsSync(join(fallback, 'SKILL.md')), 'the other host keeps its own skill');
  assert(existsSync(join(plugin, 'skills/moved/SKILL.md')), 'Codex keeps the plugin skill');
});

test('CASE-37: Codex defers a missing skill repair when the plugin list could not be read', (sb) => {
  const loose = join(sb.home, '.agents/skills/unknown-owner');
  writeSkill(loose, 'unknown-owner');
  writeSkill(join(sb.home, '.claude/skills/unknown-owner'), 'unknown-owner');
  sb.run('heal', 'codex');
  rmSync(loose, { recursive: true });
  sb.breakCodex();
  sb.run('heal', 'codex', '--changed-only');
  assert(!existsSync(loose), 'an unread catalogue cannot prove no plugin provides the skill');
});

// Claude Code lists a skill of an enabled plugin and a loose one of the same name as two, as Codex does (CASE-37 asked only Codex).
test('CASE-52: an enabled Claude Code plugin prevents a retired loose skill from coming back, and a disabled one does not', (sb) => {
  const plugin = sb.install('shScript', 'skill-owner');
  writeSkill(join(plugin, 'skills/moved'), 'moved');
  const loose = join(sb.home, '.claude/skills/moved');
  writeSkill(loose, 'moved');
  writeSkill(join(sb.home, '.agents/skills/moved'), 'moved');
  const enable = (on) => writeFileSync(sb.settingsFile, JSON.stringify({ enabledPlugins: { 'skill-owner@test': on } }));
  enable(true);
  sb.run('heal', 'claude');
  rmSync(loose, { recursive: true });
  sb.run('heal', 'claude', '--changed-only');
  assert(!existsSync(loose), 'the enabled plugin already ships it, so a link would list it twice');

  enable(false);
  writeSkill(loose, 'moved');
  sb.run('heal', 'claude');
  rmSync(loose, { recursive: true });
  sb.run('heal', 'claude', '--changed-only');
  assert(existsSync(join(loose, 'SKILL.md')), 'a disabled plugin lists nothing, so the session gets its skill back');
});
