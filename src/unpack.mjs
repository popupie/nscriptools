import { basename, extname, join, resolve } from "node:path";

import { extractEntry, readArchive } from "./archive/archive.mjs";
import {
  copyPath,
  details,
  isArchivePath,
  listFiles,
  newOutput,
  webPath,
  within,
} from "./files.mjs";
import { findGame } from "./inspect.mjs";

function pathKey(path) {
  return path.normalize("NFC").toLowerCase();
}

export async function unpackNscripter({ sourcePath, outputDir }) {
  const source = resolve(sourcePath);
  const oneArchive = isArchivePath(source) && (await details(source))?.isFile();
  const game = oneArchive ? undefined : await findGame(source);
  const sources = game
    ? game.archives.map((name) => join(game.root, name))
    : [source];
  if (sources.length === 0)
    throw new Error("No NScripter archives were found.");
  const archives = await Promise.all(sources.map(readArchive));
  for (const archive of archives) {
    if (!archive.supported)
      throw new Error(`Archive uses unsupported compression: ${archive.path}`);
  }
  const output = resolve(
    outputDir ??
      (game
        ? `${game.root} unpacked`
        : source.slice(0, -extname(source).length)),
  );
  if (game && within(game.root, output))
    throw new Error("Choose an output folder outside the game folder.");
  const loose = game
    ? await listFiles(game.root, {
        skip: (name, path) =>
          path === join(game.root, "web") ||
          name === ".git" ||
          name === ".DS_Store",
      })
    : [];
  const archiveSet = new Set(sources);
  const taken = new Set();
  return newOutput(output, async (destination) => {
    for (const path of loose) {
      if (archiveSet.has(path)) continue;
      const name = webPath(game.root, path);
      taken.add(pathKey(name));
      await copyPath(path, join(destination, name));
    }
    let files = 0;
    const ordered = [...archives].sort((left, right) => {
      const patch = (archive) =>
        game && webPath(game.root, archive.path).startsWith("patch/");
      return Number(Boolean(patch(right))) - Number(Boolean(patch(left)));
    });
    for (const archive of ordered) {
      for (const entry of archive.entries) {
        const key = pathKey(entry.path);
        if (taken.has(key)) continue;
        taken.add(key);
        await extractEntry(archive, entry, join(destination, entry.path), {
          looseGame: Boolean(game),
        });
        files += 1;
      }
    }
    return { files, outputDir: destination };
  });
}
