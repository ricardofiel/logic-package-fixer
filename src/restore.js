import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, rename, rm, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { extract, list } from 'tar';
import { mergeAppleDoubleTree } from './appledouble.js';
import { isPkgf } from './find.js';
import { formatBytes, freeSpace, removeQuarantine } from './platform.js';

/** An expected failure with a message fit for the user. */
export class RestoreError extends Error {}

const ALLOWED_TYPES = new Set([
  'File',
  'OldFile',
  'ContiguousFile',
  'Directory',
  'SymbolicLink',
  'Link',
]);

/**
 * Sniff the container format from the first bytes of the file.
 * @param {string} file
 * @returns {Promise<'tar' | 'gzip' | 'zip' | 'unknown'>}
 */
export async function detectFormat(file) {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(512);
    const { bytesRead } = await fh.read(buf, 0, 512, 0);
    if (bytesRead >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) return 'zip';
    if (bytesRead >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) return 'gzip';
    if (bytesRead >= 262 && buf.toString('latin1', 257, 262) === 'ustar') return 'tar';
    return 'unknown';
  } finally {
    await fh.close();
  }
}

/**
 * Split an archive path into its parts, dropping `.` and empty parts.
 * @param {string} p
 */
function parts(p) {
  return p.split('/').filter((s) => s !== '' && s !== '.');
}

/**
 * Read the whole archive index (no extraction) and decide how to unpack it.
 *
 * Cloud drives wrap the package contents in one folder with a numeric name,
 * so a single top-level directory is stripped. An archive whose entries sit
 * at the root is the package contents itself, so nothing is stripped.
 *
 * @param {string} file
 * @returns {Promise<{ entries: number, totalSize: number, strip: number, wrapper: string | null }>}
 */
export async function inspect(file) {
  const tops = new Set();
  const problems = [];
  let entries = 0;
  let totalSize = 0;
  let fileAtRoot = false;
  let allDotPrefixed = true;

  try {
    await list({
      file,
      strict: true,
      onEntry: (e) => {
        const raw = e.path;
        if (raw === './' || raw === '.') return;
        entries++;
        if (!raw.startsWith('./')) allDotPrefixed = false;
        const segs = parts(raw);
        if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || segs.includes('..')) {
          problems.push(`unsafe path: ${raw}`);
        }
        if (!ALLOWED_TYPES.has(e.type)) {
          problems.push(`unsupported entry type ${e.type}: ${raw}`);
        }
        if (segs.length === 0) return;
        // macOS tar adds an AppleDouble "._name" file beside each item. One
        // at the root doesn't count as package content when finding the
        // wrapper folder; once the wrapper is stripped it has no path left,
        // so it isn't extracted either.
        const appleDoubleAtRoot = segs.length === 1 && segs[0].startsWith('._');
        if (!appleDoubleAtRoot) {
          tops.add(segs[0]);
          if (segs.length === 1 && e.type !== 'Directory') fileAtRoot = true;
        }
        totalSize += e.size ?? 0;
      },
    });
  } catch (err) {
    throw new RestoreError(`cannot read archive: ${err.message}`);
  }

  if (problems.length) {
    const more = problems.length > 3 ? ` (and ${problems.length - 3} more)` : '';
    throw new RestoreError(`refusing to extract: ${problems.slice(0, 3).join('; ')}${more}`);
  }
  if (entries === 0) throw new RestoreError('archive is empty');

  const wrapped = tops.size === 1 && !fileAtRoot;
  const strip = (allDotPrefixed ? 1 : 0) + (wrapped ? 1 : 0);
  return { entries, totalSize, strip, wrapper: wrapped ? [...tops][0] : null };
}

/**
 * Check that a package on disk holds everything in the archive: each
 * entry exists with the same type. Sizes aren't compared, because Logic
 * rewrites project files when you save. AppleDouble "._" files are skipped,
 * since restoring merges them into the files they describe.
 *
 * @param {string} file the .pkgf archive
 * @param {string} target the package directory
 * @param {boolean} wrapped the archive has a wrapper folder to drop, from inspect()
 * @returns {Promise<string[]>} entries missing or of another type
 */
export async function findMissing(file, target, wrapped) {
  const paths = [];
  await list({
    file,
    onEntry: (e) => {
      const segs = parts(e.path).slice(wrapped ? 1 : 0);
      if (segs.length === 0 || segs.at(-1).startsWith('._')) return;
      paths.push({ rel: segs.join('/'), type: e.type });
    },
  });
  const missing = [];
  for (const { rel, type } of paths) {
    let s;
    try {
      s = await lstat(path.join(target, ...rel.split('/')));
    } catch {
      missing.push(rel);
      continue;
    }
    const ok =
      type === 'Directory'
        ? s.isDirectory()
        : type === 'SymbolicLink'
          ? s.isSymbolicLink()
          : s.isFile();
    if (!ok) missing.push(rel);
  }
  return missing;
}

/**
 * Read a .pkgf file's format and index, or throw a RestoreError.
 * @param {string} file
 */
async function readArchive(file) {
  const format = await detectFormat(file);
  if (format === 'zip') {
    throw new RestoreError(
      'this is a ZIP archive, which is not supported yet. Please open an issue with details of where it came from.',
    );
  }
  if (format === 'unknown') throw new RestoreError('not a tar archive');
  return inspect(file);
}

/** @param {string} p */
async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Yield the chunks of a file while reporting how many bytes were read.
 * @param {string} file
 * @param {(bytes: number) => void} [onProgress]
 */
async function* readWithProgress(file, onProgress) {
  let bytes = 0;
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) {
    bytes += chunk.length;
    onProgress?.(bytes);
    yield chunk;
  }
}

/** The temp directory currently being written, so a signal handler can clean it. */
export let activePartial = null;

/**
 * @typedef {object} RestoreOptions
 * @property {string} [outDir]       where to write the package (default: next to the .pkgf)
 * @property {boolean} [force]       replace an existing package
 * @property {boolean} [dryRun]      inspect only, write nothing
 * @property {boolean} [deleteOriginal] remove the .pkgf after success, or when
 *   the package already exists and holds everything in the archive
 * @property {(read: number, total: number) => void} [onProgress]
 */

/**
 * @typedef {object} RestoreResult
 * @property {'restored' | 'skipped' | 'dry-run'} status
 * @property {string} target
 * @property {string} [reason]
 * @property {Awaited<ReturnType<typeof inspect>>} [info]
 * @property {number} [metadataMerged] AppleDouble files turned back into macOS metadata
 * @property {boolean} [deleted] the .pkgf was deleted (or would be, on a dry run)
 * @property {string[]} warnings
 */

/**
 * Turn one `<name>.pkgf` archive back into the `<name>` package directory.
 * @param {string} file
 * @param {RestoreOptions} [opts]
 * @returns {Promise<RestoreResult>}
 */
export async function restore(file, opts = {}) {
  const name = path.basename(file);
  if (!isPkgf(name)) throw new RestoreError('not a .pkgf file');
  const outName = name.replace(/\.pkgf$/i, '');
  if (!outName) throw new RestoreError('file name is only ".pkgf"');

  const outDir = path.resolve(opts.outDir ?? path.dirname(file));
  const target = path.join(outDir, outName);
  const warnings = [];

  if (!opts.force && (await exists(target))) {
    if (!opts.deleteOriginal) {
      return { status: 'skipped', target, reason: 'already exists (use --force to replace)', warnings };
    }
    // The project was restored before. Delete the archive only if nothing
    // in it would be lost.
    const info = await readArchive(file);
    const missing = await findMissing(file, target, info.wrapper !== null);
    if (missing.length) {
      const more = missing.length > 1 ? ` and ${missing.length - 1} more` : '';
      return {
        status: 'skipped',
        target,
        reason: `already exists but lacks ${missing[0]}${more} from the archive, so the .pkgf was kept`,
        info,
        deleted: false,
        warnings,
      };
    }
    if (!opts.dryRun) await unlink(file);
    return {
      status: 'skipped',
      target,
      reason: `already exists with everything in the archive, so the .pkgf ${opts.dryRun ? 'would be' : 'was'} deleted`,
      info,
      deleted: true,
      warnings,
    };
  }

  const info = await readArchive(file);
  if (opts.dryRun) return { status: 'dry-run', target, info, deleted: !!opts.deleteOriginal, warnings };

  await mkdir(outDir, { recursive: true });
  const free = await freeSpace(outDir);
  if (free !== null && free < info.totalSize * 1.05) {
    throw new RestoreError(
      `not enough disk space: need ${formatBytes(info.totalSize)}, ${formatBytes(free)} free`,
    );
  }

  const partial = `${target}.partial-${process.pid}`;
  let metadataMerged = 0;
  await rm(partial, { recursive: true, force: true });
  await mkdir(partial);
  activePartial = partial;
  try {
    const { size } = await stat(file);
    await extract({
      input: readWithProgress(file, (n) => opts.onProgress?.(n, size)),
      cwd: partial,
      strip: info.strip,
      strict: true,
    });
    // Cloud drives store macOS metadata (Finder comments, resource forks)
    // as "._name" AppleDouble files. Put it back where it belongs.
    const ad = await mergeAppleDoubleTree(partial);
    metadataMerged = ad.merged;
    if (ad.kept.length) {
      const first = ad.kept[0];
      warnings.push(
        `kept ${ad.kept.length} "._" metadata file(s) that could not be applied, e.g. ${path.relative(partial, first.file)}: ${first.problems[0]}`,
      );
    }
    if (await exists(target)) await rm(target, { recursive: true, force: true });
    await rename(partial, target);
  } catch (err) {
    await rm(partial, { recursive: true, force: true }).catch(() => {});
    throw err instanceof RestoreError ? err : new RestoreError(`extraction failed: ${err.message}`);
  } finally {
    activePartial = null;
  }

  try {
    await removeQuarantine(target);
  } catch (err) {
    warnings.push(`could not clear the macOS quarantine flag: ${err.message}`);
  }

  if (/\.logicx$/i.test(outName)) {
    for (const expected of ['Alternatives', path.join('Resources', 'ProjectInformation.plist')]) {
      if (!(await exists(path.join(target, expected)))) {
        warnings.push(`doesn't look like a Logic project: ${expected} is missing`);
      }
    }
  }

  if (opts.deleteOriginal) await unlink(file);

  return { status: 'restored', target, info, metadataMerged, deleted: !!opts.deleteOriginal, warnings };
}
