import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { it } from 'node:test';
import { mergeAppleDoubleTree, parseAppleDouble } from '../src/appledouble.js';
import { tempDir } from './helpers.js';

/**
 * Build an AppleDouble file the way macOS writes one: a Finder info entry
 * whose tail holds the 'ATTR' block, then a resource fork entry.
 */
function makeAppleDouble({ finderInfo = Buffer.alloc(32), attrs = [], resourceFork = Buffer.alloc(0) } = {}) {
  const ENTRIES_END = 26 + 2 * 12; // 0x32
  const attrHeader = ENTRIES_END + 32 + 2;
  const entryBufs = attrs.map(({ name }) => {
    const nameBytes = Buffer.from(`${name}\0`, 'utf8');
    const size = (11 + nameBytes.length + 3) & ~3;
    return { nameBytes, size };
  });
  let dataStart = attrHeader + 36 + entryBufs.reduce((n, e) => n + e.size, 0);
  const dataEnd = dataStart + attrs.reduce((n, a) => n + a.value.length, 0);
  const buf = Buffer.alloc(dataEnd + resourceFork.length);

  buf.writeUInt32BE(0x00051607, 0);
  buf.writeUInt32BE(0x00020000, 4);
  buf.write('Mac OS X        ', 8, 'latin1');
  buf.writeUInt16BE(2, 24);
  buf.writeUInt32BE(9, 26);
  buf.writeUInt32BE(ENTRIES_END, 30);
  buf.writeUInt32BE(dataEnd - ENTRIES_END, 34);
  buf.writeUInt32BE(2, 38);
  buf.writeUInt32BE(dataEnd, 42);
  buf.writeUInt32BE(resourceFork.length, 46);

  finderInfo.copy(buf, ENTRIES_END);
  buf.write('ATTR', attrHeader, 'latin1');
  buf.writeUInt32BE(dataEnd, attrHeader + 8);
  buf.writeUInt32BE(dataStart, attrHeader + 12);
  buf.writeUInt32BE(dataEnd - dataStart, attrHeader + 16);
  buf.writeUInt16BE(attrs.length, attrHeader + 34);

  let p = attrHeader + 36;
  attrs.forEach((a, i) => {
    const { nameBytes, size } = entryBufs[i];
    buf.writeUInt32BE(dataStart, p);
    buf.writeUInt32BE(a.value.length, p + 4);
    buf.writeUInt8(nameBytes.length, p + 10);
    nameBytes.copy(buf, p + 11);
    a.value.copy(buf, dataStart);
    dataStart += a.value.length;
    p += size;
  });
  resourceFork.copy(buf, dataEnd);
  return buf;
}

const comment = Buffer.from('bplist00 Recorded in Logic Pro');

it('parses extended attributes, Finder info and resource fork', () => {
  const fi = Buffer.alloc(32);
  fi.write('AIFFTVOD', 0, 'latin1');
  const ad = parseAppleDouble(
    makeAppleDouble({
      finderInfo: fi,
      attrs: [
        { name: 'com.apple.metadata:kMDItemFinderComment', value: comment },
        { name: 'x.y', value: Buffer.from([1, 2, 3]) },
      ],
      resourceFork: Buffer.from('RSRC'),
    }),
  );
  assert.deepEqual(ad.finderInfo, fi);
  assert.deepEqual(ad.resourceFork, Buffer.from('RSRC'));
  assert.deepEqual(
    ad.attrs.map((a) => [a.name, a.value.toString('hex')]),
    [
      ['com.apple.metadata:kMDItemFinderComment', comment.toString('hex')],
      ['x.y', '010203'],
    ],
  );
});

it('treats zero Finder info and an empty resource fork as absent', () => {
  const ad = parseAppleDouble(makeAppleDouble());
  assert.equal(ad.finderInfo, null);
  assert.equal(ad.resourceFork, null);
  assert.deepEqual(ad.attrs, []);
});

it('returns null for data that is not AppleDouble', () => {
  assert.equal(parseAppleDouble(Buffer.from('just a file that starts with ._')), null);
  const truncated = makeAppleDouble({ attrs: [{ name: 'a', value: comment }] }).subarray(0, 40);
  assert.equal(parseAppleDouble(truncated), null);
});

it('merges "._" files into macOS metadata', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const dir = await tempDir();
  await writeFile(path.join(dir, 'take.aif'), 'audio');
  await writeFile(
    path.join(dir, '._take.aif'),
    makeAppleDouble({
      attrs: [
        { name: 'com.apple.metadata:kMDItemFinderComment', value: comment },
        { name: 'com.apple.quarantine', value: Buffer.from('0081;skip') },
      ],
      resourceFork: Buffer.from('RSRC'),
    }),
  );
  await writeFile(path.join(dir, '._orphan'), makeAppleDouble({ attrs: [{ name: 'a', value: comment }] }));
  await writeFile(path.join(dir, '._notes'), 'not AppleDouble');
  await writeFile(path.join(dir, 'notes'), 'x');

  const r = await mergeAppleDoubleTree(dir);
  assert.equal(r.merged, 1);
  assert.deepEqual(r.kept, []);
  assert.deepEqual((await readdir(dir)).sort(), ['._notes', '._orphan', 'notes', 'take.aif']);
  const file = path.join(dir, 'take.aif');
  const names = execFileSync('xattr', [file], { encoding: 'utf8' }).split('\n');
  assert.ok(names.includes('com.apple.metadata:kMDItemFinderComment'));
  assert.ok(!names.includes('com.apple.quarantine'));
  const hex = execFileSync('xattr', ['-px', 'com.apple.metadata:kMDItemFinderComment', file], {
    encoding: 'utf8',
  });
  assert.equal(hex.replace(/\s/g, '').toLowerCase(), comment.toString('hex'));
  assert.equal(await readFile(path.join(file, '..namedfork', 'rsrc'), 'utf8'), 'RSRC');
  assert.equal(await readFile(file, 'utf8'), 'audio');
});

it('does nothing outside macOS', { skip: process.platform === 'darwin' && 'non-macOS only' }, async () => {
  const dir = await tempDir();
  await writeFile(path.join(dir, 'a'), '');
  await writeFile(path.join(dir, '._a'), makeAppleDouble({ attrs: [{ name: 'x', value: comment }] }));
  assert.deepEqual(await mergeAppleDoubleTree(dir), { merged: 0, kept: [] });
  assert.deepEqual((await readdir(dir)).sort(), ['._a', 'a']);
});
