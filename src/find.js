import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

const PKGF = /\.pkgf$/i;

// Directories never worth descending into: macOS packages (we would be
// looking inside a project), dependency/VCS folders, and our own temp dirs.
const SKIP_DIR =
  /(\.(logicx|band|app|bundle|framework|plugin|component|vst3?|photoslibrary|musiclibrary|pages|numbers|key)|\.partial-\d+)$/i;
const SKIP_NAMES = new Set(['node_modules', '.git', '.Trash', '$RECYCLE.BIN']);

/** @param {string} name */
export function isPkgf(name) {
  return PKGF.test(name);
}

/**
 * Resolve CLI path arguments to a sorted, de-duplicated list of .pkgf files.
 * A file argument is taken as-is (even without the .pkgf suffix, so the
 * user gets a clear error later rather than silence). A directory is
 * scanned for *.pkgf files, recursively if asked. Symlinked directories
 * are not followed during a scan.
 *
 * @param {string[]} inputs
 * @param {{ recursive?: boolean }} [opts]
 * @returns {Promise<{ files: string[], errors: { path: string, message: string }[] }>}
 */
export async function findPkgfFiles(inputs, { recursive = false } = {}) {
  const found = new Set();
  const errors = [];

  async function scan(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      errors.push({ path: dir, message: err.message });
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isFile() && isPkgf(e.name)) {
        found.add(full);
      } else if (
        recursive &&
        e.isDirectory() &&
        !SKIP_NAMES.has(e.name) &&
        !SKIP_DIR.test(e.name)
      ) {
        await scan(full);
      }
    }
  }

  for (const input of inputs) {
    const abs = path.resolve(input);
    let s;
    try {
      s = await stat(abs);
    } catch (err) {
      errors.push({
        path: input,
        message: err.code === 'ENOENT' ? 'no such file or directory' : err.message,
      });
      continue;
    }
    if (s.isDirectory()) await scan(abs);
    else found.add(abs);
  }

  return { files: [...found].sort((a, b) => a.localeCompare(b)), errors };
}
