import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';

/**
 * Free bytes available to this user on the volume holding `dir`.
 * Returns `null` when the platform cannot tell us.
 * @param {string} dir
 * @returns {Promise<number | null>}
 */
export async function freeSpace(dir) {
  try {
    const s = await statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

/**
 * macOS marks files downloaded by a browser as quarantined. Remove that
 * mark from a restored package so Logic opens it without complaint.
 * No-op on other platforms.
 * @param {string} target
 * @returns {Promise<void>} rejects if `xattr` fails
 */
export function removeQuarantine(target) {
  if (process.platform !== 'darwin') return Promise.resolve();
  return new Promise((resolve, reject) => {
    execFile('xattr', ['-dr', 'com.apple.quarantine', target], (err, _out, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message));
      else resolve();
    });
  });
}

/**
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let n = bytes;
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${i === 0 ? n : n.toFixed(1)} ${units[i]}`;
}
