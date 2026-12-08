import { execFile } from 'node:child_process';
import { lstat, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

// AppleDouble ("._name") files carry a file's macOS metadata (extended
// attributes, Finder info, resource fork) on file systems and in archives
// that cannot store it natively. The format is in RFC 1740; the "ATTR"
// block for extended attributes is Apple's extension (see copyfile.c).

const MAGIC = 0x00051607;
const ENTRY_RESOURCE_FORK = 2;
const ENTRY_FINDER_INFO = 9;
const ATTR_MAGIC = 0x41545452; // 'ATTR'
const FINDER_INFO_SIZE = 32;

// Attributes we never write back: quarantine is what we are removing, and
// the others are owned by the system and can't be set by a user process.
const SKIP_ATTRS = new Set(['com.apple.quarantine', 'com.apple.macl', 'com.apple.provenance']);

// `xattr -wx` takes the value as a hex argument; stay well inside ARG_MAX.
const MAX_XATTR_BYTES = 256 * 1024;

/**
 * @typedef {object} AppleDouble
 * @property {Buffer | null} finderInfo   32 bytes, or null if absent or all zero
 * @property {Buffer | null} resourceFork null if absent or empty
 * @property {{ name: string, value: Buffer }[]} attrs
 */

/**
 * Parse an AppleDouble file. Returns null if `buf` is not one.
 * @param {Buffer} buf
 * @returns {AppleDouble | null}
 */
export function parseAppleDouble(buf) {
  if (buf.length < 26 || buf.readUInt32BE(0) !== MAGIC) return null;
  const count = buf.readUInt16BE(24);
  if (26 + count * 12 > buf.length) return null;

  const result = { finderInfo: null, resourceFork: null, attrs: [] };
  for (let i = 0; i < count; i++) {
    const at = 26 + i * 12;
    const id = buf.readUInt32BE(at);
    const offset = buf.readUInt32BE(at + 4);
    const length = buf.readUInt32BE(at + 8);
    if (offset + length > buf.length) return null;

    if (id === ENTRY_RESOURCE_FORK && length > 0) {
      result.resourceFork = buf.subarray(offset, offset + length);
    } else if (id === ENTRY_FINDER_INFO && length >= FINDER_INFO_SIZE) {
      const fi = buf.subarray(offset, offset + FINDER_INFO_SIZE);
      if (fi.some((b) => b !== 0)) result.finderInfo = fi;
      // Extended attributes follow the Finder info, after 2 bytes of padding.
      const attrStart = offset + FINDER_INFO_SIZE + 2;
      if (length > FINDER_INFO_SIZE + 2 + 36) {
        result.attrs = parseAttrBlock(buf, attrStart);
      }
    }
  }
  return result;
}

/**
 * @param {Buffer} buf
 * @param {number} start offset of the 'ATTR' header
 */
function parseAttrBlock(buf, start) {
  if (start + 36 > buf.length || buf.readUInt32BE(start) !== ATTR_MAGIC) return [];
  const num = buf.readUInt16BE(start + 34);
  const attrs = [];
  let p = start + 36;
  for (let i = 0; i < num; i++) {
    if (p + 11 > buf.length) break;
    const offset = buf.readUInt32BE(p);
    const length = buf.readUInt32BE(p + 4);
    const nameLen = buf.readUInt8(p + 10);
    if (p + 11 + nameLen > buf.length || offset + length > buf.length) break;
    // The name is stored with its terminating NUL.
    const name = buf.toString('utf8', p + 11, p + 11 + nameLen).replace(/\0+$/, '');
    attrs.push({ name, value: buf.subarray(offset, offset + length) });
    p = (p + 11 + nameLen + 3) & ~3; // entries are 4-byte aligned
  }
  return attrs;
}

function setXattr(file, name, value) {
  return new Promise((resolve, reject) => {
    execFile('xattr', ['-wx', name, value.toString('hex'), file], (err, _o, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message));
      else resolve();
    });
  });
}

/**
 * Apply one AppleDouble file's metadata to its sibling.
 * @param {string} target
 * @param {AppleDouble} ad
 * @returns {Promise<string[]>} problems, empty if all of it was applied
 */
async function apply(target, ad) {
  const problems = [];
  const isFile = (await lstat(target)).isFile();
  if (ad.resourceFork) {
    if (isFile) {
      try {
        await writeFile(path.join(target, '..namedfork', 'rsrc'), ad.resourceFork);
      } catch (err) {
        problems.push(`resource fork: ${err.message}`);
      }
    } else {
      problems.push('resource fork on a directory');
    }
  }
  const attrs = [...ad.attrs];
  if (ad.finderInfo) attrs.push({ name: 'com.apple.FinderInfo', value: ad.finderInfo });
  for (const { name, value } of attrs) {
    if (SKIP_ATTRS.has(name)) continue;
    if (value.length > MAX_XATTR_BYTES) {
      problems.push(`${name}: value too large (${value.length} bytes)`);
      continue;
    }
    try {
      await setXattr(target, name, value);
    } catch (err) {
      problems.push(`${name}: ${err.message}`);
    }
  }
  return problems;
}

/**
 * Walk `root` and turn every "._name" file that sits beside "name" back
 * into native macOS metadata on "name", then delete it. A "._" file that
 * can't be fully applied is kept, so nothing is lost. macOS only: on other
 * systems the "._" files are the right way to keep the metadata.
 *
 * @param {string} root
 * @returns {Promise<{ merged: number, kept: { file: string, problems: string[] }[] }>}
 */
export async function mergeAppleDoubleTree(root) {
  const result = { merged: 0, kept: [] };
  if (process.platform !== 'darwin') return result;

  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    const names = new Set(entries.map((e) => e.name));
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!e.isFile() || !e.name.startsWith('._') || !names.has(e.name.slice(2))) continue;
      const ad = parseAppleDouble(await readFile(full));
      if (!ad) continue; // a real file that happens to start with "._"
      const problems = await apply(path.join(dir, e.name.slice(2)), ad);
      if (problems.length) {
        result.kept.push({ file: full, problems });
      } else {
        await unlink(full);
        result.merged++;
      }
    }
  }

  await walk(root);
  return result;
}
