import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import { detectFormat, inspect, restore, RestoreError } from '../src/restore.js';
import { makeTar, wrappedLogicEntries, tempDir } from './helpers.js';

const exists = (p) => stat(p).then(() => true, () => false);

async function pkgfFixture(name = 'song.logicx') {
  const dir = await tempDir();
  const file = path.join(dir, `${name}.pkgf`);
  await makeTar(file, wrappedLogicEntries());
  return { dir, file, target: path.join(dir, name) };
}

describe('detectFormat', () => {
  it('recognises tar, zip, gzip and unknown data', async () => {
    const { file, dir } = await pkgfFixture();
    assert.equal(await detectFormat(file), 'tar');
    const zip = path.join(dir, 'a.pkgf');
    await writeFile(zip, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]));
    assert.equal(await detectFormat(zip), 'zip');
    const gz = path.join(dir, 'b.pkgf');
    await writeFile(gz, Buffer.from([0x1f, 0x8b, 8, 0]));
    assert.equal(await detectFormat(gz), 'gzip');
    const junk = path.join(dir, 'c.pkgf');
    await writeFile(junk, 'hello world'.repeat(100));
    assert.equal(await detectFormat(junk), 'unknown');
  });
});

describe('inspect', () => {
  it('strips a single wrapper folder', async () => {
    const { file } = await pkgfFixture();
    const info = await inspect(file);
    assert.equal(info.strip, 1);
    assert.equal(info.wrapper, '42465074');
    assert.equal(info.entries, 10);
    assert.ok(info.totalSize > 0);
  });

  it('does not strip when contents are at the root', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'x.logicx.pkgf');
    await makeTar(file, [{ path: 'projectData' }, { path: 'Alternatives/' }, { path: 'Resources/' }]);
    const info = await inspect(file);
    assert.equal(info.strip, 0);
    assert.equal(info.wrapper, null);
    assert.equal(info.entries, 3);
  });

  it('ignores a root AppleDouble file when finding the wrapper', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'x.logicx.pkgf');
    await makeTar(file, [{ path: '._123' }, ...wrappedLogicEntries('123')]);
    assert.equal((await inspect(file)).strip, 1);
  });

  it('handles "./" prefixed paths', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'x.logicx.pkgf');
    await makeTar(file, [{ path: './' }, ...wrappedLogicEntries('./9')]);
    const info = await inspect(file);
    assert.equal(info.strip, 2);
    assert.equal(info.wrapper, '9');
  });

  it('refuses paths that escape the package', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'x.logicx.pkgf');
    await makeTar(file, [...wrappedLogicEntries(), { path: '42465074/../../evil' }]);
    await assert.rejects(inspect(file), (err) => err instanceof RestoreError && /unsafe path/.test(err.message));
  });

  it('refuses absolute paths', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'x.logicx.pkgf');
    await makeTar(file, [{ path: '/etc/evil' }]);
    await assert.rejects(inspect(file), /unsafe path/);
  });
});

describe('restore', () => {
  it('restores a .pkgf archive into a package next to it', async () => {
    const { file, target } = await pkgfFixture();
    const r = await restore(file);
    assert.equal(r.status, 'restored');
    assert.equal(r.target, target);
    assert.deepEqual(r.warnings, []);
    assert.deepEqual((await readdir(target)).sort(), ['Alternatives', 'Media', 'Resources', 'projectData']);
    assert.equal(
      await readFile(path.join(target, 'Media', 'Audio Files', 'kick.wav'), 'utf8'),
      'content of 42465074/Media/Audio Files/kick.wav',
    );
    assert.ok(await exists(file), 'original is kept by default');
    assert.deepEqual((await readdir(path.dirname(file))).filter((n) => n.includes('.partial-')), []);
  });

  it('skips an existing target, and replaces it with force', async () => {
    const { file, target } = await pkgfFixture();
    await restore(file);
    await writeFile(path.join(target, 'stale'), 'x');
    const skipped = await restore(file);
    assert.equal(skipped.status, 'skipped');
    assert.ok(await exists(path.join(target, 'stale')));
    const forced = await restore(file, { force: true });
    assert.equal(forced.status, 'restored');
    assert.ok(!(await exists(path.join(target, 'stale'))));
  });

  it('with deleteOriginal, deletes the .pkgf of a project that already has everything', async () => {
    const { file, target } = await pkgfFixture();
    await restore(file);
    // Saving in Logic changes files; that must not block the delete.
    await writeFile(path.join(target, 'projectData'), 'edited in Logic, now a different size');
    const dry = await restore(file, { deleteOriginal: true, dryRun: true });
    assert.equal(dry.deleted, true);
    assert.match(dry.reason, /would be deleted/);
    assert.ok(await exists(file));
    const r = await restore(file, { deleteOriginal: true });
    assert.equal(r.status, 'skipped');
    assert.equal(r.deleted, true);
    assert.ok(!(await exists(file)));
    assert.ok(await exists(target));
  });

  it('with deleteOriginal, keeps the .pkgf when the existing project lacks something', async () => {
    const { file, target } = await pkgfFixture();
    await restore(file);
    await rm(path.join(target, 'Media', 'Audio Files', 'kick.wav'));
    const r = await restore(file, { deleteOriginal: true });
    assert.equal(r.status, 'skipped');
    assert.equal(r.deleted, false);
    assert.match(r.reason, /lacks Media\/Audio Files\/kick\.wav/);
    assert.ok(await exists(file));
  });

  it('with deleteOriginal, ignores "._" files and handles "./" paths when checking', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'dot.logicx.pkgf');
    await makeTar(file, [{ path: './' }, { path: './._7' }, ...wrappedLogicEntries('./7'), { path: './7/Media/._x' }]);
    await mkdir(path.join(dir, 'dot.logicx'));
    const target = path.join(dir, 'dot.logicx');
    for (const e of wrappedLogicEntries('.')) {
      const p = path.join(target, e.path);
      if (e.path.endsWith('/')) await mkdir(p, { recursive: true });
      else await writeFile(p, 'x');
    }
    const r = await restore(file, { deleteOriginal: true });
    assert.equal(r.deleted, true, r.reason);
  });

  it('writes nothing on a dry run', async () => {
    const { file, target } = await pkgfFixture();
    const r = await restore(file, { dryRun: true });
    assert.equal(r.status, 'dry-run');
    assert.equal(r.info.strip, 1);
    assert.ok(!(await exists(target)));
  });

  it('writes to outDir, creating it', async () => {
    const { file } = await pkgfFixture();
    const out = path.join(await tempDir(), 'a', 'b');
    const r = await restore(file, { outDir: out });
    assert.equal(r.target, path.join(out, 'song.logicx'));
    assert.ok(await exists(path.join(out, 'song.logicx', 'projectData')));
  });

  it('deletes the original only when asked', async () => {
    const { file, target } = await pkgfFixture();
    await restore(file, { deleteOriginal: true });
    assert.ok(await exists(target));
    assert.ok(!(await exists(file)));
  });

  it('restores non-Logic packages without Logic warnings', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'Song.band.PKGF');
    await makeTar(file, [{ path: '77/' }, { path: '77/projectData' }]);
    const r = await restore(file);
    assert.equal(r.target, path.join(dir, 'Song.band'));
    assert.deepEqual(r.warnings, []);
  });

  it('warns when a .logicx does not look like a Logic project', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'odd.logicx.pkgf');
    await makeTar(file, [{ path: '1/' }, { path: '1/readme.txt' }]);
    const r = await restore(file);
    assert.equal(r.status, 'restored');
    assert.equal(r.warnings.length, 2);
  });

  it('reports progress', async () => {
    const { file } = await pkgfFixture();
    const seen = [];
    await restore(file, { onProgress: (read, total) => seen.push([read, total]) });
    assert.ok(seen.length > 0);
    const [read, total] = seen.at(-1);
    assert.equal(read, total);
  });

  it('rejects ZIP and non-archive files with a clear message', async () => {
    const dir = await tempDir();
    const zip = path.join(dir, 'z.logicx.pkgf');
    await writeFile(zip, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]));
    await assert.rejects(restore(zip), /ZIP archive/);
    const junk = path.join(dir, 'j.logicx.pkgf');
    await writeFile(junk, 'not a tar'.repeat(100));
    await assert.rejects(restore(junk), /not a tar archive/);
  });

  it('rejects files without a .pkgf suffix', async () => {
    const dir = await tempDir();
    const f = path.join(dir, 'x.tar');
    await writeFile(f, '');
    await assert.rejects(restore(f), /not a \.pkgf file/);
  });

  it('leaves nothing behind when extraction fails', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'bad.logicx.pkgf');
    await makeTar(file, [
      ...wrappedLogicEntries('5'),
      { path: '5/escape', type: 'SymbolicLink', linkpath: '../../../outside' },
    ]);
    await assert.rejects(restore(file), RestoreError);
    assert.deepEqual(await readdir(dir), ['bad.logicx.pkgf']);
  });

  it('restores macOS metadata stored as "._" files', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'meta.logicx.pkgf');
    // A minimal AppleDouble file holding one Finder comment.
    const name = Buffer.from('com.apple.metadata:kMDItemFinderComment\0');
    const value = Buffer.from('hello');
    const ad = Buffer.alloc(0x78 + 52 + value.length);
    ad.writeUInt32BE(0x00051607, 0);
    ad.writeUInt32BE(0x00020000, 4);
    ad.writeUInt16BE(1, 24);
    ad.writeUInt32BE(9, 26);
    ad.writeUInt32BE(0x32, 30);
    ad.writeUInt32BE(ad.length - 0x32, 34);
    ad.write('ATTR', 0x54, 'latin1');
    ad.writeUInt16BE(1, 0x54 + 34);
    ad.writeUInt32BE(0x78 + 52, 0x78);
    ad.writeUInt32BE(value.length, 0x7c);
    ad.writeUInt8(name.length, 0x82);
    name.copy(ad, 0x83);
    value.copy(ad, 0x78 + 52);
    await makeTar(file, [
      ...wrappedLogicEntries('3'),
      { path: '3/Media/Audio Files/._kick.wav', body: ad },
    ]);
    const r = await restore(file);
    assert.equal(r.metadataMerged, 1);
    assert.deepEqual(r.warnings, []);
    const audio = path.join(dir, 'meta.logicx', 'Media', 'Audio Files');
    assert.deepEqual(await readdir(audio), ['kick.wav']);
    const hex = execFileSync('xattr', ['-px', 'com.apple.metadata:kMDItemFinderComment', path.join(audio, 'kick.wav')], {
      encoding: 'utf8',
    });
    assert.equal(hex.replace(/\s/g, ''), value.toString('hex').toUpperCase());
  });

  it('refuses a truncated archive', async () => {
    const { file, dir } = await pkgfFixture();
    const bytes = await readFile(file);
    await writeFile(file, bytes.subarray(0, 1024 + 100));
    await assert.rejects(restore(file), RestoreError);
    assert.deepEqual(await readdir(dir), ['song.logicx.pkgf']);
  });
});
