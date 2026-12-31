import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromPortable, toPortable } from '../src/portable.mjs';

const win = process.platform === 'win32';

test('every spelling of a home path becomes a token and comes back as it was', () => {
  const home = win ? 'C:\\Homes\\Some.One' : '/homes/Some.One';
  const forms = win ? [home, home.replaceAll('\\', '\\\\'), home.replaceAll('\\', '\\\\\\\\'), home.replaceAll('\\', '/'), home.replaceAll('\\', '//'), home.toLowerCase(), home[0].toLowerCase() + home.slice(1)] : [home, home.toUpperCase(), home.replaceAll('/', '//')];
  const sample = forms.map((f, i) => 'k' + i + '=' + f + '/x').join('\n');
  const saved = toPortable(sample, home);
  assert.doesNotMatch(saved.replaceAll(home.toUpperCase(), ''), /some\.one/i, 'an all-capital path is the one spelling no config writes');
  assert.equal(fromPortable(saved, home), sample);
  assert.equal(fromPortable('{{HOME_BS_LCD}}|{{HOME_FS_LC}}', home), win ? 'c:\\Homes\\Some.One|c:/homes/some.one' : '\\homes\\Some.One|/homes/some.one');
});

test('Portable home tokens expand when casing variants collapse on the destination', () => {
  const source = 'D:\\Profiles\\Sample';
  const target = 'e:\\profiles\\fixture';
  const saved = toPortable([source, source.toLowerCase(), 'd' + source.slice(1)].join('|'), source);
  assert.equal(fromPortable(saved, target), [target, target, target].join('|'));
});
