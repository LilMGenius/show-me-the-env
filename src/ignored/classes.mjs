// The classes of ignored file a person may choose to keep, as name patterns. A pattern without a slash matches a file name at any
// depth; one with a slash, or a leading slash, is anchored at the repository root, where ** crosses folders and * does not. A person
// replaces the classes with a JSON file { "<class>": ["<pattern>", ...] } (--classes).
// The ledger is the class kept by default and sits at a repository's root only: matching a ledger name at any depth read 76,162
// files on one machine, worktrees, clones and evidence folders included, against about 200 ledgers at repository roots. The other
// classes are chosen by name (--class evidence,notes) and match at any depth.
export const ALL_CLASSES = Object.freeze({
  ledger: ['/TODO*.md', '/PLAN*.md'],
  evidence: ['evidence/**', '**/evidence/**'],
  notes: ['NOTES*.md', 'notes/**', 'scratch/**'],
});
export const DEFAULT_CLASSES = Object.freeze({ ledger: ALL_CLASSES.ledger });

// Chosen from a measurement: the largest root ledger on one machine was 4.4 MiB while a note or an evidence file is far smaller, so
// a ledger may be four times the general limit and every other class keeps the general one.
export const MAX_BYTES = 2 * 1024 * 1024;
export const CLASS_MAX_BYTES = Object.freeze({ ledger: 8 * 1024 * 1024 });
export const maxBytesOf = (className) => CLASS_MAX_BYTES[className] ?? MAX_BYTES;

export function globToRegExp(pattern) {
  const body = pattern.slice(pattern.startsWith('/') ? 1 : 0).replace(/[.+^\${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000').replace(/\*\*/g, '\u0001').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '(?:.*/)?').replace(/\u0001/g, '.*');
  return new RegExp(pattern.includes('/') ? '^' + body + '$' : '(?:^|/)' + body + '$');
}

// The first class whose pattern matches the repository-relative path, or null.
export function classOf(relative, classes) {
  const path = relative.replaceAll('\\', '/');
  for (const [name, patterns] of Object.entries(classes)) if (patterns.some((p) => globToRegExp(p).test(path))) return name;
  return null;
}

export function validateClasses(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) throw new Error('A classes file is an object of class names, each a list of patterns.');
  for (const [name, patterns] of Object.entries(value)) {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name) || !Array.isArray(patterns) || !patterns.length || patterns.some((p) => typeof p !== 'string' || !p || p === '/' || p.startsWith('//') || p.includes('..'))) throw new Error('Class ' + name + ' must be a list of patterns (relative to the repository, a leading slash anchors at its root, no ..).');
  }
  return value;
}
