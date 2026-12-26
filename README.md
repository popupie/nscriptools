# nscriptools (WIP)

nscriptools is a command line tool for NScripter games. It can check game
files, unpack supported archives, pack folders into archives, and create a
website with Onscripter-Yuri.

Use nscriptools only with games you own or have permission to work with.

## Choose a command

- `inspect` shows the script, executables, and archive details it can detect.
- `unpack` extracts archive files into a new folder.
- `pack` creates an archive from a folder.
- `modes` lists the pack modes.
- `web` creates a website with [Onscripter-Yuri](https://github.com/YuriSizuku/OnscripterYuri).
- `serve` starts a local server for the website.

## Install

nscriptools needs Node.js 22 or newer and pnpm 10 or newer.
Install bsdtar or 7-Zip to read 7z runtime archives. Install bzip2 to unpack
NBZ files.

Install dependencies:

```sh
pnpm install
```

Make the `nscriptools` command available on your computer:

```sh
pnpm link -g
```

Use `--help` to see available commands and `--version` to check the installed
nscriptools version.

```sh
nscriptools --help
nscriptools --version
```

The short forms are `-h` and `-v`.

## Inspect

Check a game folder, `Game.exe`, or an archive:

```sh
nscriptools inspect "/path/to/Game"
```

The report shows the script, title, screen size, and archive details it can
detect. It also shows whether an archive format is supported.

## Create a website version

### Create a separate copy

By default, `web` creates a new folder and does not change the original game:

```sh
nscriptools web "/path/to/Game" "./output/Web Game"
```

This is the same as using `--separate true`. If you omit the output folder,
the tool adds ` web` to the game folder's name.

The first export downloads Onscripter-Yuri and Noto Sans JP if needed.
Pass a local Japanese font with `--font "/path/to/font.ttf"` to choose a different one.

### Cached downloads

Downloads are kept in `~/.cache/nscriptools/`

### Share one game folder

Use `--separate false` to keep the Windows EXE and website in the same game
folder.

```sh
nscriptools web "/path/to/Game" --separate false
nscriptools serve "/path/to/Game"
```

Combined mode moves the Windows executable, script, and supporting files into
`Game/arc/`, where it unpacks the archives. The browser page in `Game/web/`
loads those same assets. The exporter removes the packed archives after
a successful export.

```text
Game/
  arc/    Windows executable, script, and assets
  web/    Browser export
```

### Migrate an existing web export

Use `--migrate` to update an existing export in place.

```sh
nscriptools web "/path/to/Web Game" --migrate
```

For a combined export, pass either the game folder or its `web/` folder:

```sh
nscriptools web "/path/to/Game" --migrate
```

### Use a local runtime

Pass the official Onscripter-Yuri 0.7.6 web build as a 7z file, ZIP, or
extracted runtime folder. The text hook depends on that build's drawing code.

```sh
nscriptools web "/path/to/Game" "./output/Web Game" "/path/to/onsyuri_web.7z"
```

### Capture text

Every export captures dialogue and publishes the zero-paint contract element
used by hosts such as the RPG MV MZ Browser Player.

```sh
nscriptools web "/path/to/Game" "./output/Web Game"
nscriptools web "/path/to/Web Game" --migrate
```

Play the game and click **Transcript** to read or copy the captured dialogue.
The hook keeps up to 2,000 entries in memory for the open page. Browser code
can listen for `nscriptertext` events with `text` and `label` in `event.detail`,
or call `window.nscriptoolsText()` to read the current entries.

The Transcript control is available on standalone pages and in frames.
A player with its own overlay can set `window.nscriptoolsTextHost = true`
before the hook loads. Pages can also hide the control with
`<html data-nscriptools-transcript-ui="off">` or
`window.nscriptoolsTranscriptUi = false`.

The hidden `#nscriptools-text` element exposes the lines, rectangles, and styles
through `data-nscriptools-entries`. The hook follows the runtime's glyph
positions for dialogue, speaker labels, and history. It updates the rectangles
when the canvas resizes and marks history with `data-nscriptools-history`.

### Test the website

For a web export:

```sh
nscriptools serve "./output/Web Game"
```

## Unpack

Unpack one archive:

```sh
nscriptools unpack "/path/to/Game/arc.nsa" "./output/Assets"
```

Unpack the archives found through a game folder or executable:

```sh
nscriptools unpack "/path/to/Game" "./output/Unpacked Game"
```

If you omit the output folder, nscriptools creates a sibling folder named
after the input with ` unpacked` appended. For a single archive, it strips the
archive's extension instead.

These standard NScripter archive formats are supported.

| Format | Pack | Unpack |
| ------ | ---- | ------ |
| NSA    | Yes  | Yes    |
| SAR    | Yes  | Yes    |
| NS2    | Yes  | Yes    |

Unpack supports stored data, SPB, LZSS, and NBZ. Archives that need a key or
use a custom header may require another tool.

## Pack

Pack one folder into an archive:

```sh
nscriptools pack "/path/to/Assets" nsa "./output/arc.nsa"
```

Run `nscriptools modes` to list the other pack modes. The packer stores files
without compression. For a plain folder, if you omit the mode the tool uses
`nsa`, and if you omit the output it writes a sibling `<folder>.nsa` archive.

Pack the assets found inside an unpacked game folder:

```sh
nscriptools pack "/path/to/Unpacked Game"
```

A game folder produces a sibling `<folder> packed` folder.

## Privacy and licenses

Game files and transcripts stay on your computer. The server listens on
localhost. The runtime and font come from their own projects. See
[Third Party Notices](THIRD_PARTY_NOTICES.md).

## License

nscriptools is released under the [MIT License](LICENSE). The runtime, font,
and other third-party components are licensed under their own terms; see
[Third Party Notices](THIRD_PARTY_NOTICES.md).

## Notes

Browser play depends on the commands the game uses. Some Windows features,
including custom menus and cursors, may work differently in Onscripter-Yuri.

## Web export version

- `2026.12.25` first version.
