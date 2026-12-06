import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONFIG = '.markdown-budget.json';
const gitOptions = cwd => ({ cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
const git = (repo, args) => execFileSync('git', args, gitOptions(repo));
const isInstruction = file => /^(AGENTS(?:\.override)?|CLAUDE)\.md$/i.test(path.posix.basename(file));

function stats(bytes) {
  const text = bytes.toString('utf8');
  return { bytes: bytes.length, lines: text ? text.split('\n').length - Number(text.endsWith('\n')) : 0 };
}

function over(file, size) {
  const rootInstruction = !file.includes('/') && isInstruction(file);
  return size.bytes > (rootInstruction ? 20000 : 19999) || size.lines >= (isInstruction(file) ? 200 : 500);
}

function splitPoint(text) {
  const sections = [{ title: 'opening text', size: 0 }];
  let fence = '';
  for (const line of text.split('\n')) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence && mark) fence = mark[1];
    else if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = '';
    else if (!fence && /^ {0,3}#{1,6}\s+\S/.test(line)) sections.push({ title: line.trim(), size: 0 });
    sections.at(-1).size += Buffer.byteLength(line) + 1;
  }
  return sections.reduce((a,b) => a.size >= b.size ? a : b).title;
}

function parseConfig(text) {
  const config = text ? JSON.parse(text) : {};
  if (!config || typeof config !== 'object' || Array.isArray(config) || Object.keys(config).some(k => !['legacy','exceptions'].includes(k))) throw Error('invalid keys in ' + CONFIG);
  const { legacy = {}, exceptions = [] } = config;
  if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy) || !Array.isArray(exceptions)) throw Error('invalid lists in ' + CONFIG);
  for (const [name, size] of Object.entries(legacy)) {
    if (!size || !Number.isSafeInteger(size.bytes) || !Number.isSafeInteger(size.lines) || size.bytes < 0 || size.lines < 0 || !over(name, size)) throw Error('invalid legacy measurement for ' + name);
  }
  for (const rule of exceptions) {
    if (!rule || !['verbatim','generated'].includes(rule.kind) || typeof rule.reason !== 'string' || !rule.reason.trim()) {
      throw Error('exception needs a kind and a reason');
    }
    const pattern = rule.pattern;
    if (typeof pattern !== 'string' || !pattern.length || pattern.startsWith('/') || pattern.split('/').includes('..') || (!pattern.includes('/') && /[*?\[]/.test(pattern))) {
      throw Error('exception needs a scoped repository path');
    }
    if (rule.kind === 'generated' && !rule.generator) throw Error('generated exception needs its source generator: ' + rule.pattern);
    if (rule.kind === 'verbatim' && !rule.pattern.split('/').includes('snapshots')) throw Error('verbatim exceptions must identify a snapshot path: ' + rule.pattern);
  }
  return { legacy, exceptions };
}

function previous(repo, ref, file) {
  const result = spawnSync('git', ['show', ref + ':' + file], gitOptions(repo));
  if (result.status === 0) return result.stdout;
  if (result.status === 128 && /does not exist|exists on disk, but not in/.test(result.stderr)) return '';
  throw Error('cannot read budget baseline ' + ref + ':' + file);
}

export function markdownBudget(repo, baseRef) {
  const notes = [], info = [];
  const entries = git(repo, ['ls-files','--stage','-z']).split('\0').filter(Boolean).map(s => {
    const tab = s.indexOf('\t'); return { mode:s.slice(0,6), file:s.slice(tab+1) };
  });
  const tracked = new Set(entries.map(e=>e.file));
  const configPath = path.join(repo, CONFIG);
  const {legacy, exceptions} = parseConfig(existsSync(configPath) ? readFileSync(configPath,'utf8') : '');
  const exempt = new Map();
  for (const rule of exceptions) {
    if (rule.kind === 'generated' && !tracked.has(rule.generator)) {
      notes.push('missing tracked generator for '+rule.pattern);
      continue;
    }
    for (const file of git(repo, ['ls-files','-z','--',':(top,glob)'+rule.pattern]).split('\0').filter(Boolean)) {
      exempt.set(file, rule);
    }
  }
  const compare = new Set();
  if (baseRef && !/^[0-9a-f]{7,64}$/i.test(baseRef)) throw Error('expected a base commit SHA');
  // A force push hands CI the replaced tip as its base, a commit no ref reaches any more and so absent from the clone: the check then compares
  // with the commit and its parent as it does with no base, and says so, rather than failing a push it never measured.
  const baseFound = baseRef && !spawnSync('git',['rev-parse','--verify',baseRef+'^{commit}'],gitOptions(repo)).status;
  if (baseRef && !baseFound) info.push('base '+baseRef+' is not in this clone (a force push replaced it): compared with HEAD and HEAD^');
  if (baseFound) {
    compare.add(baseRef);
  } else if (Object.keys(legacy).length || existsSync(configPath)) {
    for (const ref of ['HEAD','HEAD^']) {
      const r = spawnSync('git',['rev-parse','--verify',ref+'^{commit}'],gitOptions(repo));
      if (!r.status) compare.add(r.stdout.trim());
    }
  }
  for (const ref of compare) {
    const previousText = previous(repo,ref,CONFIG);
    const old = parseConfig(previousText).legacy;
    for (const [name, size] of Object.entries(legacy)) {
      if (!tracked.has(name)) {notes.push('remove legacy entry for missing ' + name);continue;}
      if (previousText && !old[name]) {notes.push('legacy list gained ' + name);continue;}
      const prior = old[name] ?? stats(Buffer.from(previous(repo,ref,name)));
      if (size.bytes > prior.bytes || size.lines > prior.lines || !over(name,prior)) notes.push('legacy budget increased for ' + name);
    }
  }
  for (const {mode,file} of entries) {
    if (!/\.md$/i.test(file)) continue;
    let full = path.join(repo,file);
    if (!existsSync(full)) {notes.push('missing tracked Markdown: '+file); continue;}
    if (mode === '120000') {
      const target = lstatSync(full).isSymbolicLink() ? realpathSync(full) : path.resolve(path.dirname(full),readFileSync(full,'utf8').trim());
      const relative = path.relative(realpathSync(repo),target).split(path.sep).join('/');
      if (relative.startsWith('../') || path.isAbsolute(relative) || !/\.md$/i.test(relative) || !existsSync(target)) {
        notes.push('unmeasured Markdown link: '+file);
        continue;
      }
      if (tracked.has(relative)) continue;
      full = target;
    }
    const bytes = readFileSync(full), size = stats(bytes);
    if (!over(file,size)) {
      if (legacy[file]) notes.push('remove resolved legacy entry for '+file);
      continue;
    }
    const rule = exempt.get(file);
    if (rule) {
      info.push('Markdown '+rule.kind+' '+file+' ('+size.bytes+' bytes, '+size.lines+' lines): '+rule.reason);continue;
    }
    if (legacy[file] && compare.size && size.bytes === legacy[file].bytes && size.lines === legacy[file].lines) {
      info.push('legacy Markdown '+file+' ('+size.bytes+' bytes, '+size.lines+' lines)');continue;
    }
    notes.push(file+' ('+size.bytes+' bytes, '+size.lines+' lines): split '+splitPoint(bytes.toString('utf8'))+' into its owner file and link it here; lower a shrinking legacy entry to the new measurements');
  }
  return {notes,info};
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const requestedBase = process.argv[3] || process.env.MARKDOWN_BASE;
  const result = markdownBudget(path.resolve(process.argv[2] || '.'), /^0+$/.test(requestedBase || '') ? undefined : requestedBase);
  for (const line of result.info) console.log(line);
  for (const line of result.notes) console.error(line);
  if (result.notes.length) process.exitCode = 1;
}
