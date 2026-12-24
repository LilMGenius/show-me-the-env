// The environment a hook expects. Codex starts an MCP server with 19 variables where a hook of its own gets the whole session
// environment (measured 2026-12-25), so what the person and the machine set in Windows is read from the registry once; without
// it omo's OMO_CODEX_AUTO_UPDATE_DISABLED, for one, would be lost. Variables only the launching shell had are not seen.
import { execFileSync } from 'node:child_process';

const KEYS = ['HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment', 'HKCU\\Environment'];

export function parseRegistry(text, known) {
  const found = {};
  for (const line of text.split(/\r?\n/)) {
    const [, name, type, value] = line.match(/^ {4}(.+?) {4}(REG_SZ|REG_EXPAND_SZ) {4}(.*)$/) ?? [];
    if (name) found[name] = type === 'REG_SZ' ? value : value.replace(/%([^%]+)%/g, (whole, other) => known[other] ?? found[other] ?? whole);
  }
  return found;
}

// reg.exe prints in the console's code page, which is 949 on Korean Windows.
function decode(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('euc-kr').decode(bytes); }
}

export function hookEnvironment(own = process.env) {
  if (process.platform !== 'win32') return { ...own };
  const set = Object.assign({}, ...KEYS.map((key) => parseRegistry(decode(execFileSync('reg.exe', ['query', key], { windowsHide: true })), own)));
  const has = new Set(Object.keys(own).map((name) => name.toUpperCase()));
  return { ...Object.fromEntries(Object.entries(set).filter(([name]) => !has.has(name.toUpperCase()))), ...own };
}
