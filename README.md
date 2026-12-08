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

Cloud drives such as OneDrive and Google Drive can't hand a folder back
from their website as one download. So when you download a project from the
web, you get a single file named like this:

```
My Song.logicx.pkgf
```

Logic can't open it, and neither can Finder. The project is still all
there: the `.pkgf` file is a tar archive of the package, wrapped in a
folder with a number for a name. This tool unpacks it back into
`My Song.logicx`.

## Install

Needs [Node.js](https://nodejs.org) 22 or later. Run it without installing:

```sh
npx logic-package-fixer
```

or install it once:

```sh
npm install -g logic-package-fixer
```

It works on macOS, Windows and Linux.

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
| `--delete`        | delete each `.pkgf` once it has been restored                      |
| `-n, --dry-run`   | show what would happen and change nothing                          |
| `-q, --quiet`     | print only errors and the summary                                  |
| `-v, --verbose`   | print more detail                                                  |

The command `pkgf-fix` does the same thing and is shorter to type.

The `.pkgf` files are kept unless you pass `--delete`. A project that
already exists is skipped unless you pass `--force`. The exit code is 0 when
nothing failed, 1 when a file couldn't be restored and 2 for a bad option.

## What it does

For each `<name>.pkgf` file:

1. Reads the archive's index and checks it. It refuses archives with paths
   that would write outside the project.
2. Checks that there is enough free disk space.
3. Unpacks it into a temporary folder next to the target and removes the
   numbered wrapper folder. Only when that succeeds does it rename the
   folder to `<name>`, so an interrupted run never leaves half a project.
4. On macOS:
   - Puts back the file metadata the cloud drive stored as `._name` files
     (Finder comments, resource forks and other extended attributes), the
     same way macOS's own `tar` would.
   - Clears the "downloaded from the internet" quarantine flag.

On Windows and Linux, steps 1–3 produce a normal `.logicx` folder. Copy it
to a Mac and it opens in Logic. The `._name` files are left in place there,
because that is how macOS metadata is kept on other systems; Finder merges
them when you copy the project to a Mac.

## Avoiding it next time

- Use the cloud drive's desktop app (OneDrive, Google Drive for desktop,
  …) instead of its website to move projects between Macs.
- Or, in Finder, right-click the project and choose **Compress** before you
  upload it, and double-click the `.zip` after downloading.

## Other archive formats

The tool reads tar archives, the format cloud drives have been seen to use. If your
cloud drive gives you a `.pkgf` file in another format, the tool says so
and changes nothing. Please
[open an issue](https://github.com/ricardofiel/logic-package-fixer/issues) and
say which service it came from.

## License

MIT
