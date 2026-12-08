#!/usr/bin/env node
import { rmSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { findPkgfFiles } from './find.js';
import { formatBytes } from './platform.js';
import { RestoreError, activePartial, restore } from './restore.js';

const HELP = `Usage: logic-package-fixer [options] [paths...]

Restore macOS packages (Logic Pro .logicx projects and others) that a
cloud drive's website turned into "<name>.pkgf" archives on download.

Each path can be a .pkgf file or a directory. A directory is scanned
for *.pkgf files. With no paths, the current directory is scanned.

Options:
  -r, --recursive     also scan subdirectories
  -o, --out <dir>     write restored packages to <dir> (default: next to each .pkgf)
  -f, --force         replace a package that already exists
      --delete        delete each .pkgf once it has been restored, or when its
                      project already exists and holds everything in it
  -n, --dry-run       show what would be done, write nothing
  -q, --quiet         print only errors and the summary
  -v, --verbose       print more detail
  -h, --help          show this help
      --version       show the version
`;

function version() {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  return pkg.version;
}

export async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        recursive: { type: 'boolean', short: 'r' },
        out: { type: 'string', short: 'o' },
        force: { type: 'boolean', short: 'f' },
        delete: { type: 'boolean' },
        'dry-run': { type: 'boolean', short: 'n' },
        quiet: { type: 'boolean', short: 'q' },
        verbose: { type: 'boolean', short: 'v' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean' },
      },
    });
  } catch (err) {
    process.stderr.write(`${err.message}\n\n${HELP}`);
    return 2;
  }
  const { values: o, positionals } = args;
  if (o.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (o.version) {
    process.stdout.write(`${version()}\n`);
    return 0;
  }
  if (process.platform !== 'darwin') {
    process.stderr.write('logic-package-fixer runs on macOS only, where Logic Pro runs.\n');
    return 2;
  }
  if (o.quiet && o.verbose) {
    process.stderr.write('--quiet and --verbose cannot be used together\n');
    return 2;
  }

  const info = (msg) => !o.quiet && process.stdout.write(`${msg}\n`);
  const detail = (msg) => o.verbose && process.stdout.write(`${msg}\n`);
  const error = (msg) => process.stderr.write(`${msg}\n`);
  const cwd = process.cwd();
  const rel = (p) => path.relative(cwd, p) || '.';

  const { files, errors } = await findPkgfFiles(positionals.length ? positionals : ['.'], {
    recursive: o.recursive,
  });
  for (const e of errors) error(`✗ ${e.path}: ${e.message}`);
  if (files.length === 0) {
    info(
      errors.length
        ? 'No .pkgf files to restore.'
        : `No .pkgf files found${o.recursive ? '' : ' (use -r to search subdirectories)'}.`,
    );
    return errors.length ? 1 : 0;
  }

  const counts = { restored: 0, skipped: 0, deleted: 0, failed: errors.length };
  const showProgress = !o.quiet && process.stdout.isTTY;

  for (const file of files) {
    let lastDraw = 0;
    const onProgress = showProgress
      ? (read, total) => {
          const now = Date.now();
          if (now - lastDraw < 100 && read < total) return;
          lastDraw = now;
          const pct = total ? Math.floor((read / total) * 100) : 0;
          process.stdout.write(
            `\r  ${rel(file)}: ${pct}% (${formatBytes(read)} / ${formatBytes(total)})\x1b[K`,
          );
        }
      : undefined;
    const clearLine = () => showProgress && process.stdout.write('\r\x1b[K');

    try {
      if (showProgress) process.stdout.write(`  ${rel(file)}: reading…`);
      const r = await restore(file, {
        outDir: o.out,
        force: o.force,
        dryRun: o['dry-run'],
        deleteOriginal: o.delete,
        onProgress,
      });
      clearLine();
      if (r.status === 'skipped') {
        counts.skipped++;
        info(`- ${rel(file)}: skipped, ${rel(r.target)} ${r.reason}`);
      } else {
        counts.restored++;
        const verb = r.status === 'dry-run' ? 'would restore' : 'restored';
        info(`✓ ${rel(file)} → ${rel(r.target)} (${verb}, ${formatBytes(r.info.totalSize)})`);
        detail(
          `    ${r.info.entries} entries, ${
            r.info.wrapper ? `wrapper folder "${r.info.wrapper}" removed` : 'no wrapper folder'
          }${r.metadataMerged ? `, macOS metadata restored for ${r.metadataMerged} item(s)` : ''}${
            r.deleted ? (r.status === 'restored' ? ', .pkgf deleted' : ', .pkgf would be deleted') : ''
          }`,
        );
      }
      if (r.deleted) counts.deleted++;
      for (const w of r.warnings) error(`  ! ${w}`);
    } catch (err) {
      clearLine();
      counts.failed++;
      error(`✗ ${rel(file)}: ${err instanceof RestoreError ? err.message : err.stack}`);
    }
  }

  const label = o['dry-run'] ? 'would restore' : 'restored';
  const deleted = o.delete ? `, ${o['dry-run'] ? 'would delete' : 'deleted'} ${counts.deleted}` : '';
  const summary = `${label} ${counts.restored}, skipped ${counts.skipped}${deleted}, failed ${counts.failed}`;
  process.stdout.write(o.quiet ? `${summary}\n` : `\n${summary}\n`);
  return counts.failed ? 1 : 0;
}

function onSignal(signal) {
  if (activePartial) {
    try {
      rmSync(activePartial, { recursive: true, force: true });
    } catch {}
  }
  process.stderr.write(`\nInterrupted (${signal}).\n`);
  process.exit(130);
}

process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`${err.stack}\n`);
    process.exitCode = 1;
  },
);
