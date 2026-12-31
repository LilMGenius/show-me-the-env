// Generate the public web-chat entry and the bodies of exactly the files it lists.
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const sections = [
  ['Get started', [
    ['README.md', 'README', 'Install, try the Quickstart, and read the safe defaults before changing a machine or profile.'],
    ['references/install.md', 'Install routes', 'Choose npm, a native release candidate, or a source checkout.'],
    ['docs/CONTRACT.md', 'Product contract', 'Profile layout, restore and snapshot behavior, and verification.'],
    ['docs/SUPPORT-MATRIX.md', 'Support matrix', 'Look up which tools and settings can be saved or restored.'],
    ['references/support.md', 'Platform evidence', 'See which operations have been verified on each platform.'],
  ]],
  ['Agent skills', [
    ['skills/agenv/SKILL.md', 'agenv:agenv', 'Start here to choose the next skill.'],
    ['skills/adopt/SKILL.md', 'agenv:adopt', 'Choose, adopt and follow a published environment.'],
    ['skills/init/SKILL.md', 'agenv:init', 'Find gaps or start a profile on the source machine.'],
    ['skills/save/SKILL.md', 'agenv:save', 'Preview and save the source machine’s environment.'],
    ['skills/load/SKILL.md', 'agenv:load', 'Preview and restore an existing profile on a working machine.'],
    ['skills/backup/SKILL.md', 'agenv:backup', 'Pack and verify files and session history for a machine move.'],
    ['skills/restore/SKILL.md', 'agenv:restore', 'Put a verified offline bundle back on the destination.'],
    ['skills/update/SKILL.md', 'agenv:update', 'Audit and update an existing installation through profile maintenance.'],
    ['skills/attach/SKILL.md', 'agenv:attach', 'Set up a spare machine to take jobs, without restoring a profile to it.'],
    ['skills/patch/SKILL.md', 'agenv:patch', 'Diagnose and repair Windows plugin hooks.'],
    ['skills/contribute/SKILL.md', 'agenv:contribute', 'Triage a product gap or draft an adapter contribution.'],
  ]],
  ['Optional', [
    ['docs/WINDOWS-SETTINGS.md', 'Windows settings and personal folders', 'Preview Windows settings and keep old paths for redirected personal folders.'],
    ['docs/MACHINES.md', 'Machine and runner contract', 'Machine roles, runner setup, and job dispatch.'],
    ['AGENTS.md', 'Repository guide', 'Source owners and working rules for contributors.'],
    ['references/readme-runs.md', 'README run records', 'See the sample restore and the screenshot capture.'],
  ]],
];

// Resolve against the original file, not the concatenation; fragment links still point to their original page.
export function absoluteMarkdown(text, sourceUrl) {
  const absolute = (target) => new URL(target, sourceUrl).href;
  const destination = /^(\s*)(?:<([^>]+)>|([^\s)>]+))/;
  let fence = null;
  return text.split(/\r?\n/).map((line) => {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (mark && !fence) { fence = mark[1]; return line; }
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
      return line;
    }
    const replaceTarget = (text) => text.replace(destination, (_, gap, angle, plain) => gap + (angle ? `<${absolute(angle)}>` : absolute(plain)));
    const reference = /^( {0,3}\[[^\]]+\]:)(.*)$/.exec(line);
    if (reference) return reference[1] + replaceTarget(reference[2]);
    // Skip inline code spans so Markdown examples stay copyable.
    let copy = '', end = 0;
    for (const match of line.matchAll(/(`+)(?!`)(.+?)\1(?!`)/g)) {
      copy += rewrite(line.slice(end, match.index)) + match[0];
      end = match.index + match[0].length;
    }
    return copy + rewrite(line.slice(end));
    function rewrite(part) {
      return part.replace(/(\]\()(\s*)(?:<([^>]+)>|([^\s)>]+))/g, (_, open, gap, angle, plain) =>
        open + gap + (angle ? `<${absolute(angle)}>` : absolute(plain)));
    }
  }).join('\n');
}

export function render() {
  const pkg = JSON.parse(read('package.json'));
  const upstream = new URL(pkg.repository.url.replace(/^git\+/, ''));
  if (upstream.hostname !== 'github.com') throw new Error('The package repository needs a GitHub raw address');
  const raw = `https://raw.githubusercontent.com${upstream.pathname.replace(/\.git$/, '').replace(/\/$/, '')}/main/`;
  const url = (file) => new URL(file, raw).href;
  const title = `# ${pkg.name}\n\n> ${pkg.description}`;
  const guide = [title,
    'If you already have a profile, use its directory as the data root, not the application checkout. Before changing a machine or profile, read the [safe defaults](' + url('README.md#safe-defaults') + ') and the skill for that operation.',
    `[Full text](${url('llms-full.txt')}): The contents of the files listed below in one document.`,
    ...sections.map(([name, entries]) => `## ${name}\n\n` + entries.map(([file, label, note]) => `- [${label}](${url(file)}): ${note}`).join('\n')),
  ].join('\n\n') + '\n';
  const full = [title, ...sections.flatMap(([, entries]) => entries.map(([file, label]) => {
    const source = url(file);
    return `---\n\nSource: [${label}](${source})\n\n` + absoluteMarkdown(read(file), source).trimEnd();
  }))].join('\n\n') + '\n';
  return { 'llms.txt': guide, 'llms-full.txt': full };
}

export function drift(outputs = render()) {
  return Object.entries(outputs).filter(([file, expected]) =>
    !existsSync(path.join(root, file)) || !readFileSync(path.join(root, file)).equals(Buffer.from(expected)),
  ).map(([file]) => file);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, ...extra] = process.argv.slice(2);
  if (extra.length || !['--write', '--check'].includes(mode)) {
    console.error('usage: node tools/llms-doc.mjs --write | --check');
    process.exitCode = 2;
  } else if (mode === '--write') {
    for (const [file, text] of Object.entries(render())) writeFileSync(path.join(root, file), text);
  } else {
    const files = drift();
    if (files.length) {
      console.error(`${files.join(', ')} out of date; run node tools/llms-doc.mjs --write`);
      process.exitCode = 1;
    } else console.log('llms.txt and llms-full.txt match their sources');
  }
}
