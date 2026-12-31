// Node.js through the routes nodejs.org publishes (https://nodejs.org/en/download): winget's
// OpenJS.NodeJS.LTS package on Windows, which installs nodejs.org's own MSI, and the prebuilt
// tarball on macOS and Linux, whose sha256 agenv carries from that release's SHASUMS256.txt (signed
// by the release keys) and checks before unpacking. The tarball goes into a per-user folder agenv
// owns and onto the login PATH, so no system file changes. A version without a recorded digest is
// refused, never downloaded unchecked. agenv never uninstalls Node, since other tools need it.
import path from 'node:path';
import { commandAdapter } from '../../src/adapters.mjs';
import { LifecycleError, lifecycleAdapter, route, unsupported } from '../../src/lifecycle.mjs';
import { freshLaunch } from '../../src/fresh-launch.mjs';
import { WINGET_HINT, archiveRoot, userToolRoot, winget, wingetOffers, windowsTar } from '../../src/managers.mjs';

const SOURCES = ['https://nodejs.org/en/download', 'https://github.com/microsoft/winget-pkgs/tree/master/manifests/o/OpenJS/NodeJS/LTS'];

// nodejs.org publishes each release as .tar.xz and .tar.gz. GNU tar unpacks .tar.xz only through an external xz program, which a
// minimal Linux image lacks (measured 2026-12-11: a lab VM image had none, and node's unpack failed there), so Linux takes the
// .tar.gz every tar unpacks; macOS's tar reads xz itself and keeps the smaller .tar.xz. Each digest below is its target's format.
const FORMAT = { linux: { ext: '.tar.gz', unpack: '-xzf' }, darwin: { ext: '.tar.xz', unpack: '-xJf' } };
const TARBALLS = Object.freeze({
  // From https://nodejs.org/dist/v24.22.1/SHASUMS256.txt, read 2026-11-03 (macOS) and 2026-12-11 (Linux).
  '24.22.1': {
    'darwin-arm64': '654ba79de6155647e22321932b45f2a1ccb705976cc337c9b8e278beb085a628',
    'darwin-x64': '65e450f90a6eaacd5000f611861c4ce65fadc87f813795dc4ed0c0e5f2fca2d4',
    'linux-arm64': '33c37be234ba8bee041961047b19160f4d7d0f164e8e246f78bdd10feff148b3',
    'linux-x64': 'eb6728e77c576a35162c122c45ccadf224d89ff00abc8dae46cc2897c6002d7c',
  },
  // From https://nodejs.org/dist/v26.15.0/SHASUMS256.txt, read 2026-12-11.
  '26.15.0': {
    'darwin-arm64': '301ba5407ac685098145d542eebcba79937595064d4b65a57a94321821c2cf1f',
    'darwin-x64': '6ea62e191315c53c3151e0e28ea4bf7c170b72872774d34f9d7176b5f411aa22',
    'linux-arm64': '7fee839b2ac4e5f1ed4cf56c2e484b317e9ca8e06b7829fa10ba465a98251e67',
    'linux-x64': 'a531f5c08156828506cb0db029ef0ed4c4411482a2961763bcb1408ff2dbc0c0',
  },
});

function tarballSteps(ctx, { version }) {
  const os = ctx.platform === 'darwin' ? 'darwin' : 'linux';
  const target = os + '-' + (ctx.arch === 'arm64' ? 'arm64' : 'x64');
  const sha256 = TARBALLS[version]?.[target];
  if (!sha256) throw new LifecycleError('no-digest', 'agenv carries no sha256 for node ' + version + ' on ' + target + ' (it has ' + Object.keys(TARBALLS).join(', ') + '), and it downloads nothing it cannot check', null, 'unsupported');
  const root = userToolRoot(ctx, 'node', version);
  return [
    { fetch: { url: 'https://nodejs.org/dist/v' + version + '/node-v' + version + '-' + target + FORMAT[os].ext, sha256, as: 'archive' } },
    { mkdir: root },
    { run: ['tar', FORMAT[os].unpack, '{archive}', '-C', root, '--strip-components=1'] },
    { pathAdd: path.join(root, 'bin') },
  ];
}

// nodejs.org's own zip for the exact version, checked against that release's SHASUMS256.txt, for a
// version winget no longer offers.
const sums = async (ctx, version) => {
  const res = await (ctx.fetchImpl ?? fetch)('https://nodejs.org/dist/v' + version + '/SHASUMS256.txt', { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) return null;
  const file = 'node-v' + version + '-win-' + (ctx.arch === 'arm64' ? 'arm64' : 'x64') + '.zip';
  const line = (await res.text()).split(/\r?\n/).find((l) => l.endsWith('  ' + file));
  return line ? { file, sha256: line.split(' ')[0] } : null;
};
async function zipApply(ctx, { version }, { runSteps }) {
  const got = await sums(ctx, version);
  if (!got) return { status: 'unsupported', summary: 'nodejs.org lists no Windows zip for ' + version, records: [] };
  const root = archiveRoot(ctx, 'node', version);
  return { records: await runSteps([{ fetch: { url: 'https://nodejs.org/dist/v' + version + '/' + got.file, sha256: got.sha256, as: 'archive' } }, { mkdir: root }, { run: [windowsTar(ctx), '-xf', '{archive}', '-C', root, '--strip-components=1'] }, { pathAdd: root }], ctx) };
}
const zip = route({ os: ['windows'], name: 'nodejs.org zip', owner: 'agenv', pin: 'exact', permissions: ['network', 'path', 'write-home'], installRoot: 'the agenv tools folder, for this user', integrity: 'sha256 from the release SHASUMS256.txt, checked before unpacking', source: SOURCES[0], offers: async (ctx, v) => Boolean(await sums(ctx, v)), plan: () => [], apply: zipApply, verify: async (after, { version }, ctx) => { const l = await freshLaunch(ctx, 'node'); if (l.status !== 'satisfied') return false; after.launch = { selected: l.selected, version: (l.versionText.match(/v?(\d+\.\d+\.\d+)/) ?? [])[1] ?? null }; return after.launch.version === version; } });

const windows = (verb) => route({ os: ['windows'], name: 'winget OpenJS.NodeJS.LTS', offers: (ctx, v) => wingetOffers(ctx, 'OpenJS.NodeJS.LTS', v), manager: 'winget', managerHint: WINGET_HINT, owner: 'vendor-installer', pin: 'exact', permissions: ['network', 'elevate'], installRoot: 'Program Files\\nodejs, for every user', integrity: 'winget checks the nodejs.org MSI against the manifest InstallerSha256', source: SOURCES[1], plan: (ctx, { version }) => winget(verb, 'OpenJS.NodeJS.LTS', version) });
const tarball = route({ os: ['macos', 'linux'], manager: 'tar', owner: 'agenv', pin: 'table', permissions: ['network', 'path', 'write-home'], installRoot: '~/.local/share/agenv/tools/node/v<version>, for this user', integrity: 'sha256 from the release SHASUMS256.txt, checked before unpacking', source: SOURCES[0], plan: tarballSteps });

export const adapters = [
  lifecycleAdapter({
    id: 'node',
    // One MSI product line, so either replaces the other; OpenJS.NodeJS.<major> is chosen by version and not declared.
    packages: { winget: ['OpenJS.NodeJS.LTS', 'OpenJS.NodeJS'] },
    commands: ['node'],
    detect: commandAdapter({ id: 'node', commands: ['node'] }).detect,
    sources: SOURCES,
    defaultVersion: '24.22.1',
    operations: {
      install: [windows('install'), zip, tarball],
      update: [windows('upgrade'), zip, tarball],
      configure: unsupported('npm and Node settings (.npmrc) are profile files, which load writes through the files adapter', 'https://docs.npmjs.com/cli/configuring-npm/npmrc'),
      repair: unsupported('agenv does not repair Node in place; update or reinstall it through the installer that owns it', SOURCES[0]),
      auth: unsupported('Node holds no account; a registry token in .npmrc is a secret the person adds', 'https://docs.npmjs.com/cli/configuring-npm/npmrc'),
      service: unsupported('Node runs no background service of its own', SOURCES[0]),
      uninstall: unsupported('agenv never removes a prerequisite other tools and profiles may depend on; remove it through the installer that owns it', SOURCES[0]),
    },
  }),
];

