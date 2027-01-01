import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { load } from '../src/commands/load.mjs';
import { openJournal } from '../src/journal.mjs';
import { maintainKnownFolders } from '../src/platform/known-folders.mjs';
import { machine, put } from './helpers/restore.mjs';

const names = ['Desktop', 'Documents', 'Pictures', 'Music', 'Videos', 'Downloads'];
const exists = (file) => lstatSync(file, { throwIfNoEntry: false });

function fixture(t, platform = 'win32') {
  const m = machine(t);
  const legacy = Object.fromEntries(names.map((name) => [name, path.join(m.home, name)]));
  const folders = { ...legacy };
  const dataRoot = path.join(m.home, 'profile');
  const stateRoot = path.join(m.home, 'state');
  put(path.join(dataRoot, 'manifest.json'), {});
  const knownFolders = { readFolders: async () => ({ ...folders }) };
  if (process.platform !== 'win32') {
    const flags = new Set();
    knownFolders.linkAttributes = async (_, file, hide) => {
      if (hide) flags.add(file);
      return flags.has(file) ? 0x406 : 0x400;
    };
  }
  const ctx = { knownFolders };
  const preview = (values = {}) => load({ 'data-root': dataRoot, ...values }, {
    ...m, platform, stateRoot, ctx, journal: () => openJournal({ home: m.home, stateRoot }),
  });
  return { ...m, ...ctx, legacy, folders, preview, stateRoot };
}

test('load previews each redirected folder and applies only the approved choice', async (t) => {
  const f = fixture(t);
  for (const folder of Object.values(f.legacy).slice(2)) mkdirSync(folder);
  f.folders.Desktop = path.join(f.home, 'OneDrive', 'Desktop');
  f.folders.Documents = path.join(f.home, 'OneDrive', '문서');
  for (const folder of [f.folders.Desktop, f.folders.Documents]) mkdirSync(folder, { recursive: true });
  const first = await f.preview();
  assert.deepEqual(first.plan.actions.map((a) => a.target.split(' → ')[0]).sort(),
    ['known-folders Desktop', 'known-folders Documents']);
  const pick = [first.plan.actions.find((a) => a.target.startsWith('known-folders Documents')).target];
  const chosen = await f.preview({ pick });
  await f.preview({ pick, approve: first.plan.digest });
  assert.equal(exists(f.legacy.Desktop), undefined);
  assert.equal(exists(f.legacy.Documents), undefined);
  assert.equal(exists(f.stateRoot), undefined);
  const applied = await f.preview({ pick, approve: chosen.plan.digest });
  assert.equal(applied.exitCode, 0, applied.lines.join('\n'));
  assert.equal(realpathSync.native(f.legacy.Documents), realpathSync.native(f.folders.Documents));
  assert.equal(exists(f.legacy.Desktop), undefined);
});

test('local default folders and their files cause no changes on Windows, macOS or Linux', async (t) => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const f = fixture(t, platform);
    for (const folder of Object.values(f.legacy)) put(path.join(folder, 'keep.txt'), 'personal file');
    if (platform !== 'win32') f.folders.Desktop = path.join(f.home, 'OneDrive', 'Desktop');
    const ctx = { ...f, platform, knownFolders: { ...f.knownFolders, readFolders: async () => {
      assert.equal(platform, 'win32');
      return f.folders;
    } } };
    assert.deepEqual(await maintainKnownFolders(ctx, true), { alerts: [], updates: [] });
    assert.equal(exists(f.stateRoot), undefined);
  }
});

test('hourly maintenance links absent and empty paths and reports every protected state', async (t) => {
  const f = fixture(t);
  for (const folder of ['Desktop', 'Documents', 'Pictures', 'Music', 'Videos']) {
    f.folders[folder] = path.join(f.home, 'OneDrive', folder === 'Documents' ? '문서' : folder);
  }
  for (const folder of ['Desktop', 'Documents', 'Pictures', 'Music']) mkdirSync(f.folders[folder], { recursive: true });
  put(path.join(f.legacy.Documents, 'desktop.ini'), 'shell metadata');
  put(path.join(f.legacy.Pictures, 'family.jpg'), 'leave this here');
  put(path.join(f.legacy.Pictures, 'archive', 'notes.txt'), 'leave this here too');
  const elsewhere = path.join(f.home, 'Elsewhere');
  mkdirSync(elsewhere);
  symlinkSync(f.folders.Music, f.legacy.Music, 'junction');
  symlinkSync(elsewhere, f.legacy.Downloads, 'junction');
  // The compatibility link can be dangling because the old folder it names is absent.
  symlinkSync(f.legacy.Videos, path.join(f.legacy.Documents, 'My Videos'), 'junction');
  const ctx = { ...f, platform: 'win32', knownFolders: {
    ...f.knownFolders,
    systemLinks: async () => ['My Videos'],
  } };
  if (process.platform === 'win32') windowsAttributes(f, f.legacy.Music, '+h', '+s');
  else await f.knownFolders.linkAttributes(f.env, f.legacy.Music, true);
  const musicBefore = exists(f.legacy.Music).ino;
  const picturesBefore = exists(f.legacy.Pictures).ino;
  const audit = await maintainKnownFolders(ctx);
  assert.equal(exists(f.legacy.Desktop), undefined);
  assert.equal(exists(f.legacy.Documents).isSymbolicLink(), false);
  assert.deepEqual(audit.alerts.map((a) => a.skill), ['Desktop', 'Documents', 'Pictures', 'Videos', 'Downloads']);
  const done = await maintainKnownFolders(ctx, true);
  assert.deepEqual(done.alerts.map((a) => a.skill), ['Pictures', 'Videos', 'Downloads']);
  assert.match(done.alerts[0].message, /2 entries kept: archive, family\.jpg/);
  assert.match(done.alerts[1].message, /missing/);
  assert.match(done.alerts[2].message, /Windows names the old path/);
  for (const folder of ['Desktop', 'Documents']) {
    assert.equal(realpathSync.native(f.legacy[folder]), realpathSync.native(f.folders[folder]));
  }
  assert.equal(exists(f.legacy.Music).ino, musicBefore);
  assert.equal(exists(f.legacy.Pictures).ino, picturesBefore);
  assert.equal(readFileSync(path.join(f.legacy.Pictures, 'family.jpg'), 'utf8'), 'leave this here');
  assert.equal(readFileSync(path.join(f.legacy.Pictures, 'archive', 'notes.txt'), 'utf8'), 'leave this here too');
  assert.equal(exists(f.legacy.Videos), undefined);
  assert.equal(realpathSync.native(f.legacy.Downloads), realpathSync.native(elsewhere));
  assert.deepEqual((await maintainKnownFolders(ctx, true)).updates, []);
});

test('a wrong link or a non-system link remains at its original name', async (t) => {
  const f = fixture(t);
  for (const folder of Object.values(f.legacy)) mkdirSync(folder);
  rmdirSync(f.legacy.Desktop);
  symlinkSync(f.legacy.Pictures, f.legacy.Desktop, 'junction');
  symlinkSync(f.legacy.Music, path.join(f.legacy.Documents, 'My Music'), 'junction');
  for (const folder of ['Desktop', 'Documents']) {
    f.folders[folder] = path.join(f.home, 'OneDrive', folder);
    mkdirSync(f.folders[folder], { recursive: true });
  }
  const ctx = { ...f, platform: 'win32', knownFolders: { ...f.knownFolders, systemLinks: async () => [] } };
  const done = await maintainKnownFolders(ctx, true);
  assert.deepEqual(done.alerts.map((a) => a.skill), ['Desktop', 'Documents']);
  assert.match(done.alerts[0].message, /already links to/);
  assert.match(done.alerts[1].message, /entries kept: My Music/);
  assert.equal(realpathSync.native(f.legacy.Desktop), realpathSync.native(f.legacy.Pictures));
  assert.equal(realpathSync.native(path.join(f.legacy.Documents, 'My Music')), realpathSync.native(f.legacy.Music));
});

test('files added after a load preview invalidate its approval', async (t) => {
  const f = fixture(t);
  for (const folder of Object.values(f.legacy)) mkdirSync(folder);
  f.folders.Desktop = path.join(f.home, 'OneDrive', 'Desktop');
  mkdirSync(f.folders.Desktop, { recursive: true });
  const before = await f.preview();
  const added = path.join(f.legacy.Desktop, 'late.txt');
  put(added, 'new personal file');
  const refused = await f.preview({ approve: before.plan.digest });
  assert.match(refused.lines.join('\n'), /approval does not name this plan/);
  assert.equal(readFileSync(added, 'utf8'), 'new personal file');
  assert.equal(exists(f.legacy.Desktop).isSymbolicLink(), false);
  assert.equal(exists(f.stateRoot), undefined);
});

test('hourly replacement leaves a folder and its files if a writer adds a file during the recheck', async (t) => {
  const f = fixture(t);
  for (const folder of Object.values(f.legacy)) mkdirSync(folder);
  f.folders.Documents = path.join(f.home, 'OneDrive', '문서');
  mkdirSync(f.folders.Documents, { recursive: true });
  const desktopIni = path.join(f.legacy.Documents, 'desktop.ini');
  put(desktopIni, 'desktop metadata');
  const compatibility = path.join(f.legacy.Documents, 'My Music');
  const added = path.join(f.legacy.Documents, 'late.txt');
  symlinkSync(f.legacy.Music, compatibility, 'junction');
  let reads = 0;
  const ctx = { ...f, platform: 'win32', knownFolders: {
    ...f.knownFolders,
    systemLinks: async () => {
      if (++reads === 2) put(added, 'concurrent file');
      return ['My Music'];
    },
  } };
  const result = await maintainKnownFolders(ctx, true);
  assert.deepEqual(result.alerts.map((a) => a.skill), ['Documents']);
  assert.deepEqual(result.updates, []);
  assert.equal(readFileSync(added, 'utf8'), 'concurrent file');
  assert.equal(readFileSync(desktopIni, 'utf8'), 'desktop metadata');
  assert.equal(realpathSync.native(compatibility), realpathSync.native(f.legacy.Music));
  assert.equal(exists(f.legacy.Documents).isSymbolicLink(), false);
});

test('hourly maintenance replaces a completely empty old folder', async (t) => {
  const f = fixture(t);
  for (const folder of Object.values(f.legacy)) mkdirSync(folder);
  f.folders.Videos = path.join(f.home, 'Cloud', 'Videos');
  mkdirSync(f.folders.Videos, { recursive: true });
  const ctx = { ...f, platform: 'win32', knownFolders: f.knownFolders };
  const result = await maintainKnownFolders(ctx, true);
  assert.deepEqual(result.alerts, []);
  assert.equal(realpathSync.native(f.legacy.Videos), realpathSync.native(f.folders.Videos));
});

test('a junction cannot make the old path reachable through itself', async (t) => {
  const f = fixture(t);
  for (const [name, folder] of Object.entries(f.legacy)) if (name !== 'Desktop') mkdirSync(folder);
  f.folders.Desktop = f.home;
  f.folders.Documents = path.join(f.legacy.Documents, 'descendant');
  mkdirSync(f.folders.Documents);
  const ctx = { ...f, platform: 'win32', knownFolders: f.knownFolders };
  const done = await maintainKnownFolders(ctx, true);
  assert.deepEqual(done.alerts.map((a) => a.skill), ['Desktop', 'Documents']);
  assert.equal(exists(f.legacy.Desktop), undefined);
  assert.equal(exists(f.legacy.Documents).isSymbolicLink(), false);
});

test('Windows recognizes a compatibility junction by its hidden system attributes', { skip: process.platform !== 'win32' }, async (t) => {
  const f = fixture(t);
  for (const folder of Object.values(f.legacy)) mkdirSync(folder);
  f.folders.Documents = path.join(f.home, 'OneDrive', '문서');
  mkdirSync(f.folders.Documents, { recursive: true });
  const compatibility = path.join(f.legacy.Documents, 'My Music');
  symlinkSync(f.legacy.Music, compatibility, 'junction');
  const attrib = path.join(process.env.SystemRoot, 'System32', 'attrib.exe');
  execFileSync(attrib, ['+h', '+s', compatibility, '/l'], { windowsHide: true });
  const ctx = { ...f, platform: 'win32', env: process.env, knownFolders: f.knownFolders };
  const result = await maintainKnownFolders(ctx, true);
  assert.deepEqual(result.alerts, []);
  assert.equal(realpathSync.native(f.legacy.Documents), realpathSync.native(f.folders.Documents));
  assert.equal(exists(f.legacy.Music).isSymbolicLink(), false);
});

function windowsAttributes(f, file, ...changes) {
  const attrib = path.join(process.env.SystemRoot, 'System32', 'attrib.exe');
  return execFileSync(attrib, [...changes, file, '/l'], { windowsHide: true, encoding: 'utf8', env: { ...process.env, ...f.env } });
}

test('load approves attribute-only repair of a correct Windows junction', { skip: process.platform !== 'win32' }, async (t) => {
  const f = fixture(t);
  for (const folder of Object.values(f.legacy).filter((folder) => folder !== f.legacy.Documents)) mkdirSync(folder);
  f.folders.Documents = path.join(f.home, 'OneDrive', '문서');
  const note = path.join(f.folders.Documents, 'notes.txt');
  put(note, 'keep me');
  symlinkSync(f.folders.Documents, f.legacy.Documents, 'junction');
  windowsAttributes(f, f.legacy.Documents, '+h');
  const link = exists(f.legacy.Documents);
  const targetAttributes = windowsAttributes(f, f.folders.Documents);
  const preview = await f.preview();
  const [action] = preview.plan.actions.filter((row) => row.adapterId === 'known-folders');
  assert.match(action?.target ?? '', /hide existing link/);
  assert.doesNotMatch(windowsAttributes(f, f.legacy.Documents).split(':')[0], /S/);
  const chosen = await f.preview({ pick: [action.target] });
  assert.equal((await f.preview({ pick: [action.target], approve: chosen.plan.digest })).exitCode, 0);
  const flags = windowsAttributes(f, f.legacy.Documents).split(':')[0];
  assert.match(flags, /S/);
  assert.match(flags, /H/);
  assert.equal(exists(f.legacy.Documents).ino, link.ino);
  assert.equal(windowsAttributes(f, f.folders.Documents), targetAttributes);
  assert.equal(readFileSync(note, 'utf8'), 'keep me');
});

test('hourly maintenance logs a deleted junction being recreated until Windows returns to the old path', async (t) => {
  const f = fixture(t);
  for (const folder of Object.values(f.legacy).filter((folder) => folder !== f.legacy.Documents)) mkdirSync(folder);
  const redirected = path.join(f.home, 'OneDrive', '문서');
  f.folders.Documents = redirected;
  const note = path.join(redirected, 'notes.txt');
  put(note, 'keep me');
  const ctx = { ...f, platform: 'win32' };

  const first = await maintainKnownFolders(ctx, true);
  assert.deepEqual(first.alerts, []);
  assert.equal(realpathSync.native(f.legacy.Documents), realpathSync.native(redirected));
  if (process.platform === 'win32') {
    const flags = windowsAttributes(f, f.legacy.Documents).split(':')[0];
    assert.match(flags, /S/);
    assert.match(flags, /H/);
  }

  unlinkSync(f.legacy.Documents); // removes the link itself, a Windows junction or a symbolic link
  assert.equal(exists(f.legacy.Documents), undefined);
  assert.equal(readFileSync(note, 'utf8'), 'keep me');
  const next = await maintainKnownFolders(ctx, true);
  assert.deepEqual(next.alerts, []);
  assert.equal(next.updates.length, 1);
  assert.match(next.updates[0], /^recreated .*Documents/);
  assert.equal(realpathSync.native(f.legacy.Documents), realpathSync.native(redirected));
  assert.deepEqual(await maintainKnownFolders(ctx, true), { alerts: [], updates: [] });

  f.folders.Documents = f.legacy.Documents;
  const linkBefore = exists(f.legacy.Documents).ino;
  const kept = await maintainKnownFolders(ctx, true);
  assert.match(kept.alerts[0]?.message ?? '', /Windows names the old path, which links/);
  assert.deepEqual(kept.updates, []);
  assert.equal(exists(f.legacy.Documents).ino, linkBefore);
  unlinkSync(f.legacy.Documents);
  const absent = await maintainKnownFolders(ctx, true);
  assert.match(absent.alerts[0]?.message ?? '', /Windows now names the old path/);
  assert.deepEqual(absent.updates, []);
  assert.equal(exists(f.legacy.Documents), undefined);

  put(path.join(f.legacy.Documents, 'local.txt'), 'new local file');
  const local = await maintainKnownFolders(ctx, true);
  assert.match(local.alerts[0]?.message ?? '', /Windows now names the old path/);
  assert.deepEqual(local.updates, []);
  assert.equal(exists(f.legacy.Documents).isSymbolicLink(), false);
  assert.equal(readFileSync(path.join(f.legacy.Documents, 'local.txt'), 'utf8'), 'new local file');
  assert.equal(readFileSync(note, 'utf8'), 'keep me');
});
