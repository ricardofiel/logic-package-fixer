import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { it } from 'node:test';
import { findPkgfFiles } from '../src/find.js';
import { tempDir } from './helpers.js';

async function tree() {
  const root = await tempDir();
  const files = [
    'a.logicx.pkgf',
    'B.LOGICX.PKGF',
    'notes.txt',
    'sub/c.logicx.pkgf',
    'sub/deeper/d.band.pkgf',
    'sub/old.logicx/inside.pkgf',
    'node_modules/e.pkgf',
  ];
  for (const f of files) {
    await mkdir(path.join(root, path.dirname(f)), { recursive: true });
    await writeFile(path.join(root, f), '');
  }
  return root;
}

const rel = (root, list) => list.map((f) => path.relative(root, f).split(path.sep).join('/'));

it('finds .pkgf files in one directory, case-insensitively', async () => {
  const root = await tree();
  const { files, errors } = await findPkgfFiles([root]);
  assert.deepEqual(errors, []);
  assert.deepEqual(rel(root, files), ['a.logicx.pkgf', 'B.LOGICX.PKGF']);
});

it('descends into subdirectories with recursive, skipping packages and node_modules', async () => {
  const root = await tree();
  const { files } = await findPkgfFiles([root], { recursive: true });
  assert.deepEqual(rel(root, files), [
    'a.logicx.pkgf',
    'B.LOGICX.PKGF',
    'sub/c.logicx.pkgf',
    'sub/deeper/d.band.pkgf',
  ]);
});

it('takes file arguments as-is and de-duplicates', async () => {
  const root = await tree();
  const a = path.join(root, 'a.logicx.pkgf');
  const { files } = await findPkgfFiles([a, root, path.join(root, 'notes.txt')]);
  assert.deepEqual(rel(root, files), ['a.logicx.pkgf', 'B.LOGICX.PKGF', 'notes.txt']);
});

it('reports missing paths', async () => {
  const root = await tempDir();
  const { files, errors } = await findPkgfFiles([path.join(root, 'nope')]);
  assert.deepEqual(files, []);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /no such file/);
});
