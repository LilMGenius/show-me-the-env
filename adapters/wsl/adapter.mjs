// The Windows Subsystem for Linux itself (https://learn.microsoft.com/windows/wsl/install), Windows
// only, distinct from any distribution inside it (hermes-wsl reads those). An approved load installs it
// with wsl --install --no-distribution and updates it with wsl --update, each through one administrator
// prompt (src/platform/windows-settings.ps1). Both bring Microsoft's newest WSL and take no version, so
// a pin is the version to reach and a newer WSL meets it. A distribution stays the person's to install,
// and agenv never removes WSL. agenv reads wsl --version and the global ~/.wslconfig
// (https://learn.microsoft.com/windows/wsl/wsl-config), which the profile restores; a changed
// .wslconfig takes effect after wsl --shutdown, which stops every running distribution, so agenv
// never runs it.
import path from 'node:path';
import { lifecycleAdapter, notApplicable, route, unsupported, userAction } from '../../src/lifecycle.mjs';
import { runArgv } from '../../src/lifecycle-apply.mjs';
import { windowsHost } from '../../src/platform/windows-settings.mjs';
import { probeExists, probeFailed } from '../probes.mjs';
import { settingsFiles } from '../settings-files.mjs';

export const SOURCES = Object.freeze({ install: 'https://learn.microsoft.com/en-us/windows/wsl/install', config: 'https://learn.microsoft.com/en-us/windows/wsl/wsl-config' });
export const FILES = Object.freeze([
  { repo: 'configs/wsl/.wslconfig', live: '{HOME}/.wslconfig', optional: true, secret: false, windowsOnly: true },
]);

// wsl --version prints UTF-16 and localised labels; the first dotted four-part number is WSL's.
function parseWslVersion(text) {
  return String(text ?? '').replace(/\u0000/g, '').match(/(\d+\.\d+\.\d+\.\d+)/)?.[1] ?? null;
}

const wslExe = (ctx) => path.join((ctx.env ?? process.env).SystemRoot ?? process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe');
export async function detect(ctx) {
  const obs = { id: 'wsl', installed: false, executable: null, reachable: null, authenticated: null, inferenceVerified: null, route: null, candidates: [], ambiguities: [], settings: [] };
  if (ctx.platform !== 'win32') return obs;
  obs.settings = settingsFiles(FILES, ctx);
  if (!ctx.wslVersion && !probeExists(wslExe(ctx))) return obs;
  const r = ctx.wslVersion ? await ctx.wslVersion() : await runArgv([wslExe(ctx), '--version'], ctx, { timeoutMs: 30_000 });
  // A missing wsl.exe or the inbox usage error is an absent WSL; a query that timed out or could
  // not start answered nothing.
  if (r.timedOut || (r.error && r.error !== 'ENOENT')) throw probeFailed('wsl --version', r);
  const version = r.exit === 0 ? parseWslVersion(r.stdout?.text ?? r.stdout) : null;
  // An inbox wsl.exe without the WSL package answers --version with a usage error.
  obs.installed = version !== null;
  obs.executable = version !== null;
  if (version) obs.route = { path: wslExe(ctx), realPath: wslExe(ctx), manager: 'msix', ownership: 'system', version, architecture: null };
  return obs;
}

// Whether a WSL version is the pinned one or newer, compared field by field; a pin may name fewer fields.
function reaches(version, pin) {
  const [have, want] = [version, pin].map((v) => String(v ?? '').split('.').map(Number));
  for (let i = 0; i < want.length; i++) if ((have[i] || 0) !== (want[i] || 0)) return (have[i] || 0) > (want[i] || 0);
  return true;
}

// step names the change in windows-settings.ps1, which runs wsl.exe with these args. The version WSL reports
// afterwards decides, since what wsl.exe exits with before a restart is unconfirmed.
const elevated = (step, args) => route({
  os: ['windows'], permissions: ['network', 'elevate'], source: SOURCES.install, plan: (ctx) => [{ run: [wslExe(ctx), ...args] }],
  async apply(ctx, { version }) {
    const { reason, restart } = (await windowsHost(ctx).apply([step]))[step];
    if (restart) ctx.restartNeeded?.add('wsl');
    const after = await detect(ctx);
    const said = 'wsl ' + args.join(' ') + ' ran, and ' + (after.installed ? 'WSL is at ' + after.route.version : 'WSL does not answer wsl --version');
    if (!after.installed || !reaches(after.route.version, version)) return { status: 'failed', code: 'postcondition', summary: said + ', where the profile pins ' + version + (reason ? ': ' + reason : '') + (restart ? '; restart Windows and load again' : '') };
    return { status: 'changed', summary: said + (restart ? '; it takes effect after a restart' : '') };
  },
});

export const adapters = [
  lifecycleAdapter({
    id: 'wsl',
    packages: { winget: ['Microsoft.WSL'] },
    surface: 'environment',
    commands: ['wsl'],
    detect,
    sources: Object.values(SOURCES),
    satisfies: reaches,
    operations: {
      install: [elevated('wsl-install', ['--install', '--no-distribution']), unsupported('WSL exists only on Windows', SOURCES.install)],
      update: [elevated('wsl-update', ['--update']), unsupported('WSL exists only on Windows', SOURCES.install)],
      configure: notApplicable('%UserProfile%\\.wslconfig is a profile file, which load restores; it applies after wsl --shutdown, which you run', SOURCES.config),
      repair: unsupported('WSL repair belongs to Windows; agenv never restarts or repairs WSL', SOURCES.install),
      auth: notApplicable('WSL holds no account', SOURCES.install),
      service: unsupported('agenv starts and stops no WSL virtual machine', SOURCES.config),
      uninstall: [userAction({ os: ['windows'], instruction: 'remove WSL and its distributions yourself through Installed apps or wsl --uninstall', source: SOURCES.install }), unsupported('WSL exists only on Windows', SOURCES.install)],
    },
  }),
];

