import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeTar, wrappedLogicEntries, tempDir } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function run(args, cwd) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { cwd }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

it('restores every .pkgf in the current directory', async () => {
  const dir = await tempDir();
  await makeTar(path.join(dir, 'one.logicx.pkgf'), wrappedLogicEntries('1'));
  await makeTar(path.join(dir, 'two.logicx.pkgf'), wrappedLogicEntries('2'));
  const r = await run([], dir);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /restored 2, skipped 0, failed 0/);
  assert.deepEqual((await readdir(dir)).sort(), [
    'one.logicx',
    'one.logicx.pkgf',
    'two.logicx',
    'two.logicx.pkgf',
  ]);
  const again = await run([], dir);
  assert.match(again.stdout, /restored 0, skipped 2, failed 0/);
  const preview = await run(['--delete', '-n'], dir);
  assert.match(preview.stdout, /would restore 0, skipped 2, would delete 2, failed 0/);
  const clean = await run(['--delete'], dir);
  assert.match(clean.stdout, /restored 0, skipped 2, deleted 2, failed 0/);
  assert.deepEqual((await readdir(dir)).sort(), ['one.logicx', 'two.logicx']);
});

it('restores a single file argument', async () => {
  const dir = await tempDir();
  await makeTar(path.join(dir, 'one.logicx.pkgf'), wrappedLogicEntries());
  await makeTar(path.join(dir, 'two.logicx.pkgf'), wrappedLogicEntries());
  const r = await run(['one.logicx.pkgf'], dir);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual((await readdir(dir)).sort(), ['one.logicx', 'one.logicx.pkgf', 'two.logicx.pkgf']);
});

it('searches subdirectories with -r and writes nothing with -n', async () => {
  const dir = await tempDir();
  await makeTar(path.join(dir, 'top.logicx.pkgf'), wrappedLogicEntries());
  const sub = path.join(dir, 'a', 'b');
  await mkdir(sub, { recursive: true });
  await makeTar(path.join(sub, 'deep.logicx.pkgf'), wrappedLogicEntries());
  const flat = await run(['-n'], dir);
  assert.match(flat.stdout, /would restore 1,/);
  const deep = await run(['-n', '-r'], dir);
  assert.match(deep.stdout, /would restore 2,/);
  assert.deepEqual((await readdir(sub)), ['deep.logicx.pkgf']);
});

it('exits 1 when a file fails and 2 on bad usage', async () => {
  const dir = await tempDir();
  await writeFile(path.join(dir, 'broken.logicx.pkgf'), 'nope'.repeat(200));
  const r = await run([], dir);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /broken\.logicx\.pkgf: not a tar archive/);
  assert.match(r.stdout, /failed 1/);
  const bad = await run(['--nope'], dir);
  assert.equal(bad.code, 2);
});

it('says so when there is nothing to do', async () => {
  const dir = await tempDir();
  const r = await run([], dir);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /No \.pkgf files found \(use -r/);
});

it('prints help and version', async () => {
  const help = await run(['--help']);
  assert.match(help.stdout, /Usage: logic-package-fixer/);
  const v = await run(['--version']);
  assert.match(v.stdout, /^\d+\.\d+\.\d+/);
});
