import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { create, WriteEntry } from 'tar';

const dirs = [];
after(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

/** A fresh temporary directory, removed when the test file ends. */
export async function tempDir() {
  const d = await mkdtemp(path.join(tmpdir(), 'lpf-test-'));
  dirs.push(d);
  return d;
}

/**
 * Write a tar archive made from in-memory entries.
 * Paths are written exactly as given (unsafe ones included).
 * @param {string} file
 * @param {{ path: string, type?: string, body?: string | Uint8Array, linkpath?: string }[]} entries
 */
export async function makeTar(file, entries) {
  await create(
    { file, preservePaths: true },
    entries.map(
      (e) =>
        new WriteEntry(
          { path: e.path, type: e.type ?? (e.path.endsWith('/') ? 'Directory' : 'File'), mode: e.path.endsWith('/') ? 0o755 : 0o644, linkpath: e.linkpath },
          e.body ?? (e.path.endsWith('/') || e.type === 'SymbolicLink' ? undefined : `content of ${e.path}`),
        ),
    ),
  );
}

/** The layout cloud drives produce: a numeric wrapper folder around a Logic project. */
export function wrappedLogicEntries(wrapper = '42465074') {
  return [
    `${wrapper}/`,
    `${wrapper}/projectData`,
    `${wrapper}/Resources/`,
    `${wrapper}/Resources/ProjectInformation.plist`,
    `${wrapper}/Alternatives/`,
    `${wrapper}/Alternatives/000/`,
    `${wrapper}/Alternatives/000/ProjectData`,
    `${wrapper}/Media/`,
    `${wrapper}/Media/Audio Files/`,
    `${wrapper}/Media/Audio Files/kick.wav`,
  ].map((p) => ({ path: p }));
}
