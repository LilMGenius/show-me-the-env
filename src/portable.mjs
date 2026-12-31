// The {{HOME*}} tokens a saved profile carries instead of this machine's home path, derived the
// same way scripts/common.ps1 derives them (Get-HomeTokenMap): every separator spelling a
// config format uses (doubled for JSON, quadrupled for shell inside JSON, doubled slashes,
// native) crossed with three casings, longest first. Save takes the first matching spelling,
// but restore needs every token even when several expand to the same destination path.
// Keeping both implementations byte-equal is a test, so a profile saved by either restores
// through the other.
import { RuntimeError } from './runtime.mjs';

const SEPARATORS = [['BS4', '\\\\\\\\'], ['BS2', '\\\\'], ['FS2', '//'], ['BS', '\\'], ['FS', '/']];
const lowerDrive = (s) => (/^[A-Za-z]:/.test(s) ? s.slice(0, 2).toLowerCase() + s.slice(2) : s);
const CASINGS = [['', (s) => s], ['LC', (s) => s.toLowerCase()], ['LCD', lowerDrive]];

export function homeTokenMap(home) {
  const h = home.replace(/[\\/]+$/, '');
  const canonical = h.includes('\\') ? '\\' : '/';
  const map = [];
  for (const [sepId, sep] of SEPARATORS) {
    for (const [caseId, apply] of CASINGS) {
      const value = apply(h.split(canonical).join(sep));
      map.push({ token: '{{HOME' + [sepId, caseId].filter(Boolean).map((x) => '_' + x).join('') + '}}', value });
    }
  }
  return map.sort((a, b) => b.value.length - a.value.length);
}

export const toPortable = (text, home) => homeTokenMap(home).reduce((s, e) => s.split(e.value).join(e.token), text);
export const fromPortable = (text, home) => homeTokenMap(home).reduce((s, e) => s.split(e.token).join(e.value), text);

export const TEXT_EXTENSIONS = new Set(['.json', '.jsonc', '.toml', '.yaml', '.yml', '.md', '.rules', '.cjs', '.js', '.mjs', '.ts', '.xml', '.vbs', '.cmd', '.bat', '.ps1', '.sh', '.txt', '.conf', '.ini', '']);

// Portable tokens stay data: the same mapping common.ps1's Expand-Token applies, with every
// value supplied by the caller rather than read from this process.
export function expandTokens(text, { home, cliProxyApiHome, windows = process.platform === 'win32' }) {
  let out = text.replaceAll('{HOME}', home);
  if (out.includes('{CLI_PROXY_API_HOME}')) {
    if (!cliProxyApiHome) throw new RuntimeError('token-unresolved', '{CLI_PROXY_API_HOME} has no value');
    out = out.replaceAll('{CLI_PROXY_API_HOME}', cliProxyApiHome);
  }
  return windows ? out.replaceAll('/', '\\') : out;
}
