// The bulk copy and move of agenv machine transfer: what of the chosen folders goes, what stays and why, then FastCopy's run and what
// its log proves. A file counts as copied only when FastCopy verified it, and a move removes a source file only after FastCopy compared
// it with its copy.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { EXIT } from '../../exit-codes.mjs';
import { rebuildableBelow } from '../../rebuildable.mjs';
import { TransferError, contains } from './bundle.mjs';
import { fastCopyRuns, keyOf, runFastCopy } from './fastcopy.mjs';

const at = (file) => fs.lstatSync(file, { throwIfNoEntry: false });
const add = (counts, reason) => { counts[reason] = (counts[reason] ?? 0) + 1; };

// The path with the links on its way resolved, for a path that may not exist yet.
function realPath(file) {
  if (at(file)) return fs.realpathSync.native(file);
  const parent = path.dirname(file);
  return parent === file ? file : path.join(realPath(parent), path.basename(file));
}

// Each chosen folder and the folder of its name it becomes below the destination.
function sourcesOf({ roots, destination, home, again }) {
  if (!roots?.length) throw new TransferError('Select at least one folder with --root.');
  const sources = roots.map((root) => {
    const source = path.resolve(home, root);
    if (!at(source)?.isDirectory()) throw new TransferError('Choose an existing folder that is not a link: ' + source);
    const { root: drive } = path.parse(source);
    if (source === drive) throw new TransferError('Choose folders on the drive instead of the whole drive ' + source);
    const reason = rebuildableBelow(drive, again)(path.relative(drive, source).split(path.sep).join('/'), true);
    if (reason) throw new TransferError(source + ' is left out: ' + reason + '.');
    return { source, target: path.join(destination, path.basename(source)) };
  });
  const real = sources.map(({ source, target }) => [realPath(source), realPath(target)]);
  for (const [i, [source, target]] of real.entries()) {
    for (const [j, [other, otherTarget]] of real.entries()) {
      if (contains(source, otherTarget) || contains(otherTarget, source)) throw new TransferError('The destination and ' + source + ' overlap. Choose a separate folder.');
      if (i !== j && (contains(source, other) || contains(target, otherTarget))) throw new TransferError('Two chosen folders overlap or have the same name: ' + source + ' and ' + other);
    }
  }
  return sources;
}

// Everything below one source: folders to make, files to copy, folders that can be had again and entries nobody reads here. A folder
// that can be had again is never entered. An earlier move may have taken the manifest that proves a build folder and left the folder, so
// a move also reads what stands beside that folder's place at the destination.
function readTree({ source, target }, again, move) {
  const tree = { source, target, folders: [], files: [], leftOut: [], unread: [] };
  const enter = (rel) => {
    let entries;
    try { entries = fs.readdirSync(path.join(source, rel), { withFileTypes: true }); } catch (error) {
      tree.unread.push({ rel, directory: true, why: 'the folder cannot be listed (' + error.code + ')' });
      return;
    }
    tree.folders.push(rel);
    const manifestMoved = move && at(path.join(target, rel))?.isDirectory();
    for (const entry of entries) {
      const child = rel ? rel + '/' + entry.name : entry.name;
      const file = path.join(source, child);
      if (entry.isDirectory()) {
        const reason = again(file) ?? (manifestMoved ? again(path.join(target, child)) : null);
        if (reason) tree.leftOut.push({ rel: child, directory: true, reason }); else enter(child);
      } else if (entry.isFile()) {
        try {
          const { size, mtimeMs } = fs.lstatSync(file);
          tree.files.push({ rel: child, size, mtime: mtimeMs });
        } catch (error) { tree.unread.push({ rel: child, why: 'its size and time cannot be read (' + error.code + ')' }); }
      } else tree.unread.push({ rel: child, link: true, why: 'a link or special file, neither followed nor copied' });
    }
  };
  enter('');
  return tree;
}

// Whether the destination already holds the file as FastCopy's Size/Date rule reads it. A drive that keeps times to 2 seconds or 10
// milliseconds (FAT, exFAT) shows a round time, and FastCopy allows for it.
const alreadyThere = (file, there) => there.size === file.size && Math.abs(there.mtimeMs - file.mtime) <= (there.mtimeMs % 10 === 0 ? 2000 : 0);

// Sorts each file into new, same, updates (an older copy is there) and replaces (what is there is newer, or as new with another size).
function compare(tree) {
  const blocked = (rel) => { throw new TransferError('The destination holds something else where this goes: ' + path.join(tree.target, rel) + '. Move it away first.', EXIT.conflict); };
  tree.missingFolders = tree.folders.filter((rel) => { const there = at(path.join(tree.target, rel)); if (there && !there.isDirectory()) blocked(rel); return !there; }).length;
  for (const file of tree.files) {
    const there = at(path.join(tree.target, file.rel));
    if (there && !there.isFile()) blocked(file.rel);
    file.state = !there ? 'new' : alreadyThere(file, there) ? 'same' : there.mtimeMs < file.mtime ? 'updates' : 'replaces';
    file.needs = file.state === 'same' ? 0 : Math.max(0, file.size - (there?.size ?? 0));
  }
}

function freeBytes(folder) {
  let there = folder;
  while (!at(there) && there !== path.dirname(there)) there = path.dirname(there);
  const { bavail, bsize } = fs.statfsSync(there);
  return bavail * bsize;
}

// What a copy or move would do, read from folder listings and file times without opening a file that goes. onlineOnly names the files
// whose contents a cloud client has not downloaded. The approval covers what a person decides on: the folders, the destination, what is
// left out and each newer file that would be lost there. It leaves the other files out, since a folder in use changes between a preview
// and its run.
export async function planBulk({ move, roots, destination, home, again, onlineOnly }) {
  const trees = sourcesOf({ roots, destination, home, again }).map((source) => readTree(source, again, move));
  const absent = new Set((await onlineOnly(trees.flatMap((tree) => tree.folders.map((rel) => path.join(tree.source, rel))))).map(keyOf));
  const plan = { move, destination, trees, files: 0, bytes: 0, copies: 0, copyBytes: 0, neededBytes: 0, same: 0, updates: 0, replaces: [], leftOutByReason: {}, leftOut: [], unread: [], availableBytes: freeBytes(destination) };
  for (const tree of trees) {
    const { true: online = [], false: files = [] } = Object.groupBy(tree.files, ({ rel }) => absent.has(keyOf(path.join(tree.source, rel))));
    tree.files = files;
    tree.unread.push(...online.map(({ rel }) => ({ rel, why: 'online only, so have its cloud client download it first' })));
    compare(tree);
    for (const file of files) {
      plan.files++;
      plan.bytes += file.size;
      plan.neededBytes += file.needs;
      if (file.state === 'same') plan.same++; else { plan.copies++; plan.copyBytes += file.size; }
      if (file.state === 'updates') plan.updates++;
      if (file.state === 'replaces') plan.replaces.push(path.join(tree.target, file.rel));
    }
    for (const { rel, reason } of tree.leftOut) { add(plan.leftOutByReason, reason); plan.leftOut.push({ path: path.join(tree.source, rel), reason }); }
    for (const { rel, why } of tree.unread) plan.unread.push({ path: path.join(tree.source, rel), why });
  }
  plan.pending = (move ? plan.files : plan.copies) + trees.reduce((sum, tree) => sum + tree.missingFolders, 0);
  plan.approval = createHash('sha256').update(JSON.stringify([move ? 'move' : 'copy', destination, trees.map((tree) => tree.source), plan.leftOut, plan.replaces])).digest('hex');
  return plan;
}

// Runs FastCopy over the wanted files of one tree and gathers what the logs prove. The logs themselves can lie in the tree, below the
// temporary folder of a home that is copied whole, and are kept out of it.
async function pass(mode, tree, wanted, { fastCopy, logs, signal, progress }) {
  const proof = { verified: new Set(), errors: new Map() };
  const [top, own] = [realPath(tree.source), realPath(logs)];
  const ownLogs = contains(top, own) ? [{ rel: path.relative(top, own).split(path.sep).join('/'), directory: true }] : [];
  for (const run of fastCopyRuns({ folders: tree.folders, files: wanted, out: [...tree.leftOut, ...tree.unread, ...ownLogs] })) {
    if (signal?.aborted) break;
    const source = path.join(tree.source, run.dir);
    progress?.((mode === 'diff' ? 'copying ' : 'comparing ') + source);
    const log = path.join(logs, String(fs.readdirSync(logs).length + 1) + '-' + mode + '.log');
    const { verified, errors } = await runFastCopy(fastCopy, { mode, source, into: path.dirname(path.join(tree.target, run.dir)), exclude: run.exclude, include: run.include, log });
    for (const file of verified) proof.verified.add(file);
    for (const [key, error] of errors) proof.errors.set(key, error);
  }
  return proof;
}

// Splits the wanted files into those FastCopy verified and those it did not, each of the latter with its words for why. An error about
// anything else, such as a folder, is kept as its own line.
function settle(tree, wanted, { verified, errors }, otherwise) {
  const settled = { proven: [], failed: [] };
  for (const file of wanted) {
    const [source, target] = [tree.source, tree.target].map((root) => path.join(root, file.rel));
    const error = [source, target].map(keyOf).map((key) => { const found = errors.get(key); errors.delete(key); return found; }).find(Boolean);
    if (!error && verified.has(keyOf(target))) settled.proven.push(file); else settled.failed.push({ path: source, why: error?.why ?? otherwise });
  }
  settled.failed.push(...errors.values());
  return settled;
}

// Removes one source file whose copy FastCopy just compared with it, unless it changed since the run read it or is that copy itself, seen
// through a second path. Gives the reason it was kept, or null.
function removeSource(tree, file) {
  const source = path.join(tree.source, file.rel);
  try {
    const now = fs.lstatSync(source, { bigint: true });
    const copy = fs.lstatSync(path.join(tree.target, file.rel), { bigint: true });
    if (now.dev === copy.dev && now.ino === copy.ino) return 'its copy is the same file seen through another path';
    if (Number(now.size) !== file.size || fs.lstatSync(source).mtimeMs !== file.mtime) return 'it changed while the move ran';
    fs.unlinkSync(source);
    return null;
  } catch (error) { return 'copied, but it could not be removed (' + error.code + ')'; }
}

// Carries out a reviewed plan. Every file ends up copied, already there or under failed with a reason, and every file a move could not
// prove stays where it was.
export async function runBulk(plan, { fastCopy, signal, progress }) {
  if (plan.neededBytes > plan.availableBytes) throw new TransferError('The destination has ' + plan.availableBytes + ' bytes free and the copy needs ' + plan.neededBytes + '. Nothing was copied.', EXIT.failure);
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), 'agenv-fastcopy-'));
  const context = { fastCopy, logs, signal, progress };
  const done = { copied: 0, copiedBytes: 0, removed: 0 };
  // The comparison can meet a file the copy already failed on, so each path keeps its first reason.
  const failed = new Map();
  const fail = (entries) => { for (const entry of entries) if (!failed.has(keyOf(entry.path))) failed.set(keyOf(entry.path), entry); };
  for (const tree of plan.trees) {
    const wanted = tree.files.filter((file) => file.state !== 'same');
    const copy = settle(tree, wanted, await pass('diff', tree, wanted, context), 'FastCopy did not copy it');
    done.copied += copy.proven.length;
    done.copiedBytes += copy.proven.reduce((sum, file) => sum + file.size, 0);
    fail(copy.failed);
    if (signal?.aborted) break;
    for (const rel of tree.folders) fs.mkdirSync(path.join(tree.target, rel), { recursive: true });
    if (!plan.move) continue;
    const held = [...copy.proven, ...tree.files.filter((file) => file.state === 'same')];
    const compared = settle(tree, held, await pass('verify', tree, held, context), 'FastCopy could not confirm its copy');
    fail(compared.failed);
    if (signal?.aborted) break;
    for (const file of compared.proven) {
      const why = removeSource(tree, file);
      if (why) fail([{ path: path.join(tree.source, file.rel), why }]); else done.removed++;
    }
    for (const rel of tree.folders.toSorted((a, b) => b.length - a.length)) {
      try { fs.rmdirSync(path.join(tree.source, rel)); } catch (error) {
        if (error.code !== 'ENOTEMPTY') fail([{ path: path.join(tree.source, rel), why: 'the emptied folder could not be removed (' + error.code + ')' }]);
      }
    }
  }
  done.failed = [...failed.values()];
  // The logs hold the path and hash of every file, so they stay only where they explain a failure.
  if (done.failed.length) done.logs = logs; else fs.rmSync(logs, { recursive: true, force: true });
  return done;
}
