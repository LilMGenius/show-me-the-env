// The rustup lists: its toolchains and each one's components.
import { fromCommand, lines } from './list-program.mjs';
import { runManagedCommand } from './managed-command.mjs';

const rustupToolchainNames = fromCommand(['rustup', 'toolchain', 'list'], (t) => lines(t).filter((l) => !/^no installed toolchains/i.test(l)).map((l) => l.split(' ')[0]));
// rustup names a toolchain <channel>[-<date>]-<host>, and its components carry that host in their names.
const rustupHost = (toolchain) => /^(?:stable|beta|nightly|\d+\.\d+(?:\.\d+)?(?:-beta(?:\.\d+)?)?)(?:-\d{4}-\d{2}-\d{2})?-(.+)$/.exec(toolchain)?.[1] ?? null;

// Every component of every toolchain rustup lists, as '<toolchain> <component>'. It reads everything installed, as
// the toolchain list does, and not only declared items: a toolchain's components are this machine's own inventory,
// put there by rustup component add or by the rustup profile the toolchain was installed with, so the machine a save
// runs on is their source as it is for every package list, and a load adds whatever a machine whose rustup profile
// installs fewer lacks; the ones a toolchain install brings read as there once it ran. rustup lists a component with
// the target it is built for (rust-analyzer-x86_64-pc-windows-msvc); the toolchain's own host is cut, so the item
// names the component as rustup component add takes it, and a cross target's (rust-std-wasm32-unknown-unknown) keeps
// its target. A toolchain rustup toolchain link added (a local build) has no components and is passed over.
async function readRustupComponents(ctx) {
  const toolchains = await rustupToolchainNames(ctx);
  if (!toolchains.ok) return toolchains;
  const have = [];
  for (const t of toolchains.have) {
    const r = await runManagedCommand(ctx, ['rustup', 'component', 'list', '--installed', '--toolchain', t], { fresh: true, timeoutMs: 120_000 });
    if (r.missing) return { ok: false, missing: true, reason: 'rustup is not on PATH' };
    if (r.status !== 'satisfied') {
      if (/does not support components/.test(r.err + r.text)) continue;
      return { ok: false, reason: r.reason };
    }
    const host = rustupHost(t);
    for (const c of lines(r.text)) have.push(t + ' ' + (host && c.endsWith('-' + host) ? c.slice(0, -host.length - 1) : c));
  }
  return { ok: true, have };
}
const rustupComponentAdd = (p) => { const [toolchain, component] = p.split(' '); return ['rustup', 'component', 'add', '--toolchain', toolchain, component]; };

export const rustupToolchains = { exe: 'rustup', read: fromCommand(['rustup', 'toolchain', 'list'], (t) => lines(t).map((l) => l.split(' ')[0])), install: (p) => ['rustup', 'toolchain', 'install', p] };

// '<toolchain> <component>' (readRustupComponents); a component waits for its toolchain's install in the same load.
export const rustupComponents = { exe: 'rustup', read: readRustupComponents, install: rustupComponentAdd, after: (p) => ['packageLists.rustupToolchains:' + p.split(' ')[0]] };
