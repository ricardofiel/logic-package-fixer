# logic-package-fixer

Restore Logic Pro projects, and other macOS packages, that a cloud drive
turned into `.pkgf` archives when you downloaded them.

```sh
npx logic-package-fixer
```

## The problem

On a Mac, a Logic Pro project (`My Song.logicx`) looks like one file, but
it is really a folder, called a *package*, that holds the project data and
your audio. GarageBand projects (`.band`) and many other documents work the
same way.

When you download a project from a cloud drive's website, you can end up
with a single file named like this:

```
My Song.logicx.pkgf
```

Logic can't open it, and neither can Finder. The project is still all
there: the `.pkgf` file is a tar archive of the package, wrapped in a
folder with a number for a name. This tool unpacks it back into
`My Song.logicx`.

## Why it happens

Packages are a macOS idea. To Windows, Linux, web browsers and cloud
servers, `My Song.logicx` is an ordinary folder with hundreds of files in
it. A cloud drive has to choose how to store it: as a folder of separate
files, or packed into one file. Packing has real advantages. One upload
replaces hundreds, the project can't end up half-synced, and the macOS
metadata that only a Mac can store (Finder comments, resource forks)
survives the trip.

Cloud drives such as OneDrive, Google Drive and others pack packages into
one file on the Mac, in the drive's desktop app. The `.pkgf` files examined so
far (from OneDrive, for example) show this:

- They are tar archives, while the drive's website downloads ordinary
  folders as ZIP files, so the archive wasn't made at download time.
- They contain `._name` files, the format macOS uses for metadata when it
  writes an archive. So the archive was built on a Mac, by the desktop app.
- The folder inside has a number for a name (`42465074`) rather than the
  project's name, which looks like an ID the app chose while packing.
- `.pkgf` (probably "package file") is the drive's own tag for such an item.

The desktop app on another Mac knows to unpack this format, so when you sync
with the app you never see a `.pkgf`. The website doesn't unpack it: it
hands you the stored file as it is, with `.pkgf` added. Your browser saves
it, macOS doesn't recognise the extension, and Logic can't open it.

Each drive may pack packages a little differently. If yours gives you a
`.pkgf` this tool can't read, see [Other archive formats](#other-archive-formats).

## Install

Needs [Node.js](https://nodejs.org) 22 or later. Run it without installing:

```sh
npx logic-package-fixer
```

or install it once:

```sh
npm install -g logic-package-fixer
```

It runs on macOS only, like Logic Pro.

### From source

```sh
git clone https://github.com/ricardofiel/logic-package-fixer.git
cd logic-package-fixer
npm install
npm link
```

`npm link` makes the `logic-package-fixer` and `pkgf-fix` commands run your
copy of the code. If you switch Node versions (for example with nvm), run it
again. To remove the commands: `npm unlink -g logic-package-fixer`.

## Usage

```sh
# every .pkgf file in the current folder
logic-package-fixer

# one file
logic-package-fixer "My Song.logicx.pkgf"

# a folder, including all its subfolders
logic-package-fixer -r ~/Music

# see what would happen first
logic-package-fixer -n -r ~/Music
```

| Option            | What it does                                                       |
| ----------------- | ------------------------------------------------------------------ |
| `-r, --recursive` | also search subfolders                                             |
| `-o, --out <dir>` | put restored projects in `<dir>` instead of next to each `.pkgf`   |
| `-f, --force`     | replace a project that already exists                              |
| `--delete`        | delete each `.pkgf` once it has been restored (see below)          |
| `-n, --dry-run`   | show what would happen and change nothing                          |
| `-q, --quiet`     | print only errors and the summary                                  |
| `-v, --verbose`   | print more detail                                                  |

The command `pkgf-fix` does the same thing and is shorter to type.

A project that already exists is skipped unless you pass `--force`. With
`-r`, the search doesn't look inside existing packages (such as `.logicx`
folders), `node_modules` or `.git`.

Each run ends with a summary such as `restored 4, skipped 0, failed 0`. The
exit code is 0 when nothing failed, 1 when a file couldn't be restored and 2
for a bad option.

### Deleting the `.pkgf` files

The `.pkgf` files are kept unless you pass `--delete`. A good routine is to
restore, open each project in Logic, and then run the tool again with
`--delete`:

```sh
logic-package-fixer           # restore
# ...open the projects in Logic...
logic-package-fixer --delete  # clean up
```

With `--delete`, a `.pkgf` is deleted:

- right after its project has been restored, or
- if its project already exists and has every file and folder that is in the
  archive. File sizes aren't compared, because Logic rewrites project files
  when you save. If anything is missing, the `.pkgf` is kept and the tool
  says which file.

Deleted files skip the Trash. Add `-n` to see what would be deleted first.

## What it does

For each `<name>.pkgf` file:

1. Reads the archive's index and checks it. It refuses archives with paths
   that would write outside the project.
2. Checks that there is enough free disk space.
3. Unpacks it into a temporary folder next to the target and removes the
   numbered wrapper folder. Only when that succeeds does it rename the
   folder to `<name>`, so an interrupted run never leaves half a project.
4. Puts back the file metadata the cloud drive stored as `._name` files
   (Finder comments, resource forks and other extended attributes), the same
   way macOS's own `tar` would.
5. Clears the "downloaded from the internet" quarantine flag.
6. For a `.logicx`, warns if the result doesn't look like a Logic project
   (no `Alternatives` folder or `Resources/ProjectInformation.plist`).
7. With `--delete`, deletes the `.pkgf`.

## Avoiding it next time

- Use the cloud drive's desktop app (OneDrive, Google Drive for desktop,
  …) instead of its website to move projects between Macs.
- Or, in Finder, right-click the project and choose **Compress** before you
  upload it, and double-click the `.zip` after downloading.

## Other archive formats

The tool reads tar archives, which is what the `.pkgf` files checked so far
contain. If your cloud drive gives you a `.pkgf` file in another format, the
tool says so and changes nothing. Please
[open an issue](https://github.com/ricardofiel/logic-package-fixer/issues)
and say which service it came from.

## Development

```sh
npm install
npm test
```

The tests build small `.pkgf` archives on the fly, so no sample files are
needed. GitHub Actions runs them on macOS for every push.

### Releasing

The [Publish workflow](.github/workflows/publish.yml) publishes the version in
`package.json` to npm. It runs the tests first and skips versions that are
already on npm.

```sh
npm version patch   # or minor / major: bumps package.json, commits, tags vX.Y.Z
git push --follow-tags
```

Pushing the `vX.Y.Z` tag starts the workflow, and the tag must match
`package.json`. You can also start it by hand from the Actions tab
(**Publish → Run workflow**), with an optional dry run. Pre-release versions
such as `1.1.0-beta.1` are published under the `next` dist-tag.

The workflow uses npm
[trusted publishing](https://docs.npmjs.com/trusted-publishers), so the
repository holds no npm token. On npmjs.com, the package's settings list this
repository and `publish.yml` as its trusted publisher.

## License

MIT
