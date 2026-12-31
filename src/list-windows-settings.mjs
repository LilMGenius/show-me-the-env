// The profile's windowsSettings list: Windows settings that need administrator rights or a restart, and winget's
// archive setting, by the names below. It is read without administrator rights. The elevated ones a load applies share
// one elevated process, so it shows one administrator prompt however many it turns on. docs/LISTS.md owns the rules.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { appendMember, at, spans, style } from './json-text.mjs';
import { item } from './list-program.mjs';
import { APPLY_TIMEOUT_MS, windowsHost } from './platform/windows-settings.mjs';
import { writeAtomic } from './rollback.mjs';

const BOOT = 'hypervisor-at-boot';
const LONG_PATHS = 'long-paths';
const TAR = 'winget-tar';
const FEATURES = ['Microsoft-Windows-Subsystem-Linux', 'VirtualMachinePlatform', 'Microsoft-Hyper-V-All', 'Containers-DisposableClientVM', 'Containers'];
export const WINDOWS_SETTINGS = Object.freeze([...FEATURES, BOOT, LONG_PATHS, TAR]);
const NEEDS_VIRTUALIZATION = ['VirtualMachinePlatform', 'Microsoft-Hyper-V-All', 'Containers-DisposableClientVM', BOOT];

// System.Volume.BitLockerProtection, whose 2 is off. Any other value leaves the boot setting alone.
const BITLOCKER_OFF = 2;
const BITLOCKER = { 1: 'is on', 3: 'is encrypting', 4: 'is decrypting', 5: 'is suspended', 6: 'has it locked' };

const wingetSettings = (ctx) => path.join(ctx.home, 'AppData', 'Local', 'Packages', 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe', 'LocalState', 'settings.json');
// winget's settings file may hold comments and trailing commas. Each is blanked in place, so an offset found in the
// result is the same offset in the file and an edit there keeps them.
const plainJson = (text) => text
  .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (m, string) => string ?? m.replace(/[^\r\n]/g, ' '))
  .replace(/("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/g, (m, string) => string ?? ' ');
const wingetText = (ctx) => (existsSync(wingetSettings(ctx)) ? readFileSync(wingetSettings(ctx), 'utf8') : '{}\n');

function wingetUsesTar(ctx) {
  try { return at(spans(plainJson(wingetText(ctx))), 'installBehavior.archiveExtractionMethod')?.value === 'tar'; }
  catch (e) { throw new Error('the winget settings file cannot be read: ' + e.message); }
}

function setWingetTar(ctx) {
  const text = wingetText(ctx);
  const plain = plainJson(text);
  const root = spans(plain);
  const method = at(root, 'installBehavior.archiveExtractionMethod');
  const behavior = at(root, 'installBehavior');
  const next = method ? text.slice(0, method.start) + '"tar"' + text.slice(method.end)
    : behavior ? appendMember(text, behavior, 'archiveExtractionMethod', 'tar', style(plain, root))
      : appendMember(text, root, 'installBehavior', { archiveExtractionMethod: 'tar' }, style(plain, root));
  writeAtomic(wingetSettings(ctx), next);
}

// What the machine holds: have names each setting that is on or waits only for a restart, cannot says why this machine
// does not take one, waiting names the listed ones a restart finishes, and note tells both for the listed entries.
async function read(ctx, profile, entries = []) {
  if (ctx.platform !== 'win32') return { ok: true, have: [] };
  const seen = await windowsHost(ctx).read(FEATURES);
  const unread = FEATURES.find((n) => !seen.pending.includes(n) && ![undefined, 1, 2, 3].includes(seen.features[n]));
  if (unread) return { ok: false, reason: 'Windows gives no usable state for the feature ' + unread };
  if (typeof seen.hypervisor !== 'boolean' || typeof seen.startOptions !== 'string') return { ok: false, reason: 'Windows does not say whether it started the hypervisor at boot' };
  const on = {
    ...Object.fromEntries(FEATURES.map((n) => [n, seen.features[n] === 1])),
    // A guest sees its host's hypervisor, so the boot option of this start has to say AUTO as well.
    [BOOT]: seen.hypervisor && /\bHYPERVISORLAUNCHTYPE=AUTO\b/i.test(seen.startOptions),
    [LONG_PATHS]: seen.longPaths === 1,
    [TAR]: wingetUsesTar(ctx),
  };
  const have = WINDOWS_SETTINGS.filter((n) => on[n] || seen.pending.includes(n));
  const cannot = {};
  const refuse = (names, reason) => { for (const n of names) if (!have.includes(n)) cannot[n] ??= reason; };
  refuse(FEATURES.filter((n) => seen.features[n] === undefined), 'this Windows edition does not have it');
  refuse(FEATURES.filter((n) => seen.features[n] === 3), 'Windows reports it as absent here');
  // The firmware flag reads false while a hypervisor runs, so it counts only without one.
  if (!seen.hypervisor && seen.virtualization === false) refuse(NEEDS_VIRTUALIZATION, 'virtualization is turned off in the firmware');
  if (seen.bitlocker !== BITLOCKER_OFF) refuse([BOOT], BITLOCKER[seen.bitlocker] ? 'BitLocker on the system drive ' + BITLOCKER[seen.bitlocker] + ', so the boot setting is left alone' : 'whether BitLocker protects the system drive cannot be read, so the boot setting is left alone');
  if (!existsSync(path.dirname(wingetSettings(ctx)))) refuse([TAR], 'winget has no settings folder for this user');
  const listed = entries.map((e) => e.item);
  const waiting = listed.filter((n) => seen.pending.includes(n));
  const refused = listed.filter((n) => cannot[n]).map((n) => n + ' (' + cannot[n] + ')');
  const note = [waiting.length ? 'waiting for a restart: ' + waiting.join(', ') : '', refused.length ? 'not possible here: ' + refused.join(', ') : ''].filter(Boolean).join('; ');
  return { ok: true, have, cannot, waiting, ...(note ? { note } : {}) };
}

export const windowsSettingsList = {
  key: 'windowsSettings',
  items: (p, ctx) => (ctx.platform !== 'win32' ? [] : (p.windowsSettings ?? []).map((n) => item('windowsSettings', n, { permissions: [n === TAR ? 'write-home' : 'elevate'] }))),
  read,
  present: (e, r) => r.have.includes(e.item),
  operation: 'configure', resource: (id) => 'config:windows-settings/' + id, timeoutMs: APPLY_TIMEOUT_MS,
  async apply(ctx, e) {
    if (e.item === TAR) { setWingetTar(ctx); return { status: 'satisfied' }; }
    // The first elevated setting of a run hands over every approved one; the others wait for the same answer.
    ctx.windowsChanges ??= windowsHost(ctx).apply(e.approved.filter((n) => n !== TAR));
    const { reason, restart } = (await ctx.windowsChanges)[e.item] ?? { reason: 'the elevated process gave no answer for it' };
    if (reason) return { status: 'failed', reason };
    if (restart) ctx.restartNeeded?.add(e.item);
    return { status: 'satisfied', note: restart ? 'it takes effect after a restart' : e.item === LONG_PATHS ? 'a program started before this may not see it' : null };
  },
  // Elsewhere the list stays as the profile holds it.
  save: (ctx, { declared, have }) => (ctx.platform === 'win32' ? have : declared),
};
