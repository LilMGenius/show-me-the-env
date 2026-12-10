// The classes of ignored file a person may choose to keep, as name patterns. A pattern without a slash matches a file name at any
// depth; one with a slash is anchored at the repository root, a leading slash only anchoring it as in .gitignore, and ** crosses
// folders while * does not. A ledger is kept at the repository root, so a ledger-shaped copy deep in an evidence folder is evidence.
// work is the text coding-agent plugins write into the .omo and .re0 folders at a checkout's root (plans, memos, run evidence); it
// comes before evidence, so a file there is work under either name. The defaults name no one's convention beyond these common ones;
// a person replaces them with a JSON file { "<class>": ["<pattern>", ...] } (--classes).
const WORK_TEXT = ['md', 'json', 'jsonl', 'html', 'txt', 'csv'];
export const DEFAULT_CLASSES = Object.freeze({
  ledger: ['/TODO*.md', '/PLAN*.md'],
  work: ['.omo', '.re0'].flatMap((folder) => WORK_TEXT.map((ext) => '/' + folder + '/**/*.' + ext)),
  evidence: ['evidence/**', '**/evidence/**'],
  notes: ['NOTES*.md', 'notes/**', 'scratch/**'],
});

export function globToRegExp(pattern) {
  const body = pattern.replace(/^\//, '').replace(/[.+^\${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000').replace(/\*\*/g, '\u0001').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '(?:.*/)?').replace(/\u0001/g, '.*');
  return new RegExp(pattern.includes('/') ? '^' + body + '$' : '(?:^|/)' + body + '$');
}

// The same patterns as git pathspecs, so git lists only what a class could match and never reports a folder no class reaches into.
// A pattern git's glob reads differently ([ ] and \ are classes and escapes to git, literals here; ** beside a name crosses folders
// here and not in git) gives no pathspecs at all: git then lists every ignored file and classOf sorts them, as it does in any case.
export function pathspecsOf(classes) {
  const patterns = Object.values(classes).flat();
  if (patterns.some((p) => /[[\]\\]|[^/]\*\*|\*\*[^/]/.test(p))) return [];
  return patterns.map((p) => ':(glob)' + (p.startsWith('/') ? p.slice(1) : p.includes('/') ? p : '**/' + p));
}

// The first class whose pattern matches the repository-relative path, or null. A scan asks this of every file it walks, so each
// pattern is compiled once.
const compiled = new Map();
const patternOf = (p) => compiled.get(p) ?? compiled.set(p, globToRegExp(p)).get(p);
export function classOf(relative, classes) {
  const path = relative.replaceAll('\\', '/');
  for (const [name, patterns] of Object.entries(classes)) if (patterns.some((p) => patternOf(p).test(path))) return name;
  return null;
}

export function validateClasses(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) throw new Error('A classes file is an object of class names, each a list of patterns.');
  for (const [name, patterns] of Object.entries(value)) {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name) || !Array.isArray(patterns) || !patterns.length || patterns.some((p) => typeof p !== 'string' || !p.replace(/^\//, '') || p.startsWith('//') || p.includes('..'))) throw new Error('Class ' + name + ' must be a list of patterns (relative, no ..).');
  }
  return value;
}
