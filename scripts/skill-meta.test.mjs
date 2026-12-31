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
import { COMMANDS, OWN_WORDS } from '../bin/agenv.mjs';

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

test('every place a store or a host shows the product says what README opens with', () => {
  const said = JSON.parse(read('package.json')).description;
  const claude = JSON.parse(read('.claude-plugin/plugin.json')), codex = JSON.parse(read('.codex-plugin/plugin.json')), market = JSON.parse(read('.claude-plugin/marketplace.json'));
  assert.deepEqual([claude.description, codex.description, market.metadata.description, ...market.plugins.map((p) => p.description)], Array(3 + market.plugins.length).fill(said));
  assert.ok(codex.interface.longDescription.startsWith(said), 'the Codex listing opens with it');
  assert.ok(read('README.md').split(/\r?\n/).find((l) => /^[A-Za-z]/.test(l)).startsWith(said), 'README opens with it');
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

// The commands and skills a skill sends an agent to, read from its code: a fenced line or an inline span that starts
// with agenv names a command, and a span agenv:<name> names a skill. Prose around them may change freely.
export function routes(markdown) {
  const fenced = [...markdown.matchAll(/^```[^\n]*\n([\s\S]*?)^```/gm)].flatMap((m) => m[1].split('\n'));
  const spans = [...markdown.replace(/^```[^\n]*\n[\s\S]*?^```/gm, '').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
  const code = [...fenced, ...spans].map((s) => s.trim());
  return {
    commands: new Set(code.map((s) => s.match(/^agenv ([a-z][a-z-]*)(?: |$)/)?.[1]).filter(Boolean)),
    skills: new Set(code.map((s) => s.match(/^agenv:([a-z0-9-]+)$/)?.[1]).filter(Boolean)),
  };
}

// What keeps a command from being found, starting where a person starts: the entry skill, then the skills it names.
export function routingProblems(bodies, entry, commands) {
  const of = Object.fromEntries(Object.entries(bodies).map(([name, body]) => [name, routes(body)]));
  const reached = [entry, ...of[entry].skills].filter((name) => of[name]);
  const found = new Set(reached.flatMap((name) => [...of[name].commands]));
  return [
    ...Object.keys(bodies).filter((name) => !reached.includes(name)).map((name) => entry + ' does not route to the skill ' + name),
    ...commands.filter((c) => !found.has(c)).map((c) => 'no skill reaches agenv ' + c),
    ...Object.entries(of).flatMap(([name, r]) => [
      ...[...r.commands].filter((c) => !commands.includes(c)).map((c) => name + ' names agenv ' + c + ', which the CLI does not have'),
      ...[...r.skills].filter((s) => !bodies[s]).map((s) => name + ' names the skill agenv:' + s + ', which does not exist'),
    ]),
  ];
}

test('every command of the CLI is reached from the entry skill, and every command a skill names exists', () => {
  const bodies = Object.fromEntries(skills.map((name) => [name, read('skills/' + name + '/SKILL.md')]));
  assert.deepEqual(routingProblems(bodies, 'agenv', [...COMMANDS.keys(), ...OWN_WORDS.keys()]), []);
});

test('the routing check names an orphan command, an orphan skill and a command that is gone', () => {
  const bodies = { agenv: 'Use `agenv:save` or `agenv doctor --gaps`.', save: '```sh\nagenv save --data-root x\nagenv sync\n```\nThe agenv lists command.', load: '`agenv load`' };
  assert.deepEqual(routingProblems(bodies, 'agenv', ['save', 'load', 'doctor', 'lists']), [
    'agenv does not route to the skill load',
    'no skill reaches agenv load',
    'no skill reaches agenv lists',
    'save names agenv sync, which the CLI does not have',
  ]);
});

test('the check fails a missing file, a short blurb, a prompt naming another skill and an unquoted value', () => {
  const good = 'interface:\n  display_name: "X"\n  short_description: "twenty five characters long!"\n  default_prompt: "Use $x now."\n';
  assert.deepEqual(openaiYamlProblems(good, 'x'), []);
  assert.equal(openaiYamlProblems(null, 'x').length, 1);
  assert.ok(openaiYamlProblems(good.replace('twenty five characters long!', 'short'), 'x').length);
  assert.ok(openaiYamlProblems(good, 'y').length);
  assert.ok(openaiYamlProblems('interface:\n  display_name: X: y\n', 'x').length);
});
