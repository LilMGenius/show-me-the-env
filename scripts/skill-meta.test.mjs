// Every skill under skills/ carries agents/openai.yaml with the three values hosts list it by:
// a title, a 25 to 64 character blurb and a default prompt naming $<skill>. The file is read in one
// shape every YAML parser reads alike (a top-level key line, then two-space keys with a double-quoted
// value or true/false), since this repository has no YAML dependency.
// Measured 2026-11-02: init, load and save had no openai.yaml and nothing here checked it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS = path.join(ROOT, 'skills');
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');

export function openaiYamlProblems(src, name) {
  if (src == null) return ['agents/openai.yaml missing'];
  const values = {};
  let section = '';
  for (const line of src.replace(/\r\n/g, '\n').split('\n')) {
    if (!line.trim()) continue;
    const top = line.match(/^([a-z_]+):$/);
    if (top) { section = top[1]; continue; }
    const kv = line.match(/^  ([a-z_]+): (?:"([^"\\]*)"|(true|false))$/);
    if (!kv || !section) return ['line outside the readable shape: ' + line.slice(0, 40)];
    values[section + '.' + kv[1]] = kv[2] ?? kv[3];
  }
  const out = [];
  if (!values['interface.display_name']) out.push('no display_name');
  const blurb = values['interface.short_description'] || '';
  if (blurb.length < 25 || blurb.length > 64) out.push('short_description is ' + blurb.length + ' characters, not 25 to 64');
  if (!(values['interface.default_prompt'] || '').includes('$' + name)) out.push('default_prompt does not name $' + name);
  return out;
}

const skills = readdirSync(SKILLS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();

test('skill folders, host manifests and the README index agree', () => {
  const claude = JSON.parse(read('.claude-plugin/plugin.json'));
  const codex = JSON.parse(read('.codex-plugin/plugin.json'));
  assert.equal(codex.name, claude.name);
  assert.ok(skills.includes(claude.name), 'the plugin must have an entry skill');
  assert.deepEqual(claude.skills.slice().sort(), skills.map((name) => `./skills/${name}`));
  assert.equal(path.resolve(ROOT, codex.skills), SKILLS, 'Codex must discover the same directory');

  const index = [...read('README.md').matchAll(/^\| \[`([^`:]+):([^`]+)`\]\(skills\/([^/]+)\/SKILL\.md\) \|/gm)];
  for (const [, plugin, name, dir] of index) {
    assert.equal(plugin, claude.name);
    assert.equal(name, dir);
  }
  assert.deepEqual(index.map(([, , name]) => name).sort(), skills);
});

test('every skill has a matching frontmatter name and readable openai.yaml', () => {
  for (const name of skills) {
    assert.match(name, /^[a-z0-9-]{1,63}$/);
    const body = readFileSync(path.join(SKILLS, name, 'SKILL.md'), 'utf8');
    const frontmatter = body.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
    assert.equal(frontmatter?.match(/^name: (.+)$/m)?.[1], name, 'frontmatter name must equal the skill folder');
    const file = path.join(SKILLS, name, 'agents', 'openai.yaml');
    assert.deepEqual(openaiYamlProblems(existsSync(file) ? readFileSync(file, 'utf8') : null, name), [], name);
  }
});

test('the check fails a missing file, a short blurb, a prompt naming another skill and an unquoted value', () => {
  const good = 'interface:\n  display_name: "X"\n  short_description: "twenty five characters long!"\n  default_prompt: "Use $x now."\n';
  assert.deepEqual(openaiYamlProblems(good, 'x'), []);
  assert.equal(openaiYamlProblems(null, 'x').length, 1);
  assert.ok(openaiYamlProblems(good.replace('twenty five characters long!', 'short'), 'x').length);
  assert.ok(openaiYamlProblems(good, 'y').length);
  assert.ok(openaiYamlProblems('interface:\n  display_name: X: y\n', 'x').length);
});
