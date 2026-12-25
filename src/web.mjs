import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import { extractEntry } from "./archive/archive.mjs";
import { WEB_EXPORT_VERSION, WEB_SCRIPT_NAMES } from "./constants.mjs";
import {
  copyPath,
  details,
  isArchivePath,
  newOutput,
  noOutput,
  within,
} from "./files.mjs";
import { findGame } from "./inspect.mjs";
import {
  loadDefaultFont,
  loadRuntime,
  runtimeOutput,
  RUNTIME_VERSION,
} from "./runtime.mjs";
import {
  ARCHIVE_ASSETS_DIR,
  archiveWebAssets,
  findArchivedFont,
  fileUrl,
  sharedWebSources,
  webFile,
  withSharedGameAssets,
} from "./web-assets.mjs";

export async function packageNscripterGame({
  sourcePath,
  outputDir,
  runtimePath,
  fontPath,
  separate = true,
}) {
  const game = await findGame(sourcePath);
  if (
    !game.scriptInfo?.verified ||
    !WEB_SCRIPT_NAMES.includes(game.script.toLowerCase())
  ) {
    throw new Error(
      "Web export needs 0.txt, 00.txt, or a supported nscript.dat.",
    );
  }
  const output = resolve(
    outputDir ?? (separate ? `${game.root} web` : join(game.root, "web")),
  );
  if (separate && within(game.root, output))
    throw new Error("Choose an output folder outside the game folder.");
  if (!separate && output !== join(game.root, "web")) {
    throw new Error(
      "Set the combined output to the web folder inside the game.",
    );
  }
  await noOutput(output);
  const write = async () => {
    const files = await sharedWebSources(game.root);
    const originalFont = files.find(
      ({ name }) => name.toLowerCase() === "default.ttf",
    );
    const suppliedFont = fontPath && resolve(fontPath);
    const archivedFont =
      separate && !suppliedFont && !originalFont
        ? await findArchivedFont({ root: game.root, archives: game.archives })
        : undefined;
    const [runtime, downloadedFont] = await Promise.all([
      loadRuntime(runtimePath),
      originalFont || suppliedFont || archivedFont
        ? undefined
        : loadDefaultFont(),
    ]);
    const assets = files.filter((file) => file !== originalFont);
    const title = game.scriptInfo.title ?? basename(game.root);
    const key = createHash("sha256")
      .update(title)
      .update("\0")
      .update(basename(game.root))
      .digest("hex")
      .slice(0, 20);
    const prefix = separate ? "game/" : "../";
    const args = [`--enc:${game.scriptInfo.encoding}`, "--debug:1"];
    const index = {
      title,
      gamedir: `/onsyuri/${key}`,
      savedir: `/onsyuri_save/${key}`,
      args,
      lazyload: true,
    };
    const fontName =
      originalFont?.name ??
      (archivedFont ? archivedFont.entry.path : undefined);
    const font = webFile({
      path: "default.ttf",
      url:
        fontName && !suppliedFont ? fileUrl(prefix, fontName) : "default.ttf",
    });
    const metadata = {
      title,
      engine: "nscripter",
      layout: separate ? "separate" : "combined",
      runtime: runtimePath
        ? "Local Onscripter-Yuri"
        : `Onscripter-Yuri ${RUNTIME_VERSION}`,
      exportVersion: WEB_EXPORT_VERSION,
      hookText: true,
    };
    const browserFiles = await runtimeOutput(runtime);
    return await newOutput(output, async (destination) => {
      if (separate) {
        index.files = await archiveWebAssets(
          assets.map(({ path, name }) => ({
            path: name,
            url: fileUrl(prefix, name),
            source: path,
          })),
          join(destination, ARCHIVE_ASSETS_DIR),
        );
      } else {
        index.files = assets
          .filter(({ name }) => !isArchivePath(name))
          .map(({ name }) =>
            webFile({ path: name, url: fileUrl(prefix, name) }),
          );
      }
      index.files.push(font);
      if (separate) {
        for (const { path, name } of assets) {
          if (!isArchivePath(name))
            await copyPath(path, join(destination, "game", name));
        }
      }
      if (suppliedFont)
        await copyPath(suppliedFont, join(destination, "default.ttf"));
      else if (downloadedFont) {
        await writeFile(join(destination, "default.ttf"), downloadedFont[0]);
        await writeFile(
          join(destination, "NotoSansJP-OFL.txt"),
          downloadedFont[1],
        );
      } else if (separate) {
        if (originalFont) {
          await copyPath(
            originalFont.path,
            join(destination, "game", originalFont.name),
          );
        } else if (archivedFont) {
          await extractEntry(
            archivedFont.archive,
            archivedFont.entry,
            join(destination, "game", archivedFont.entry.path),
            { looseGame: true },
          );
        }
      }
      for (const [name, data] of browserFiles)
        await writeFile(join(destination, name), data);
      await writeFile(
        join(destination, "onsyuri_index.json"),
        jsonSource(index),
      );
      await writeFile(
        join(destination, "browser-game.json"),
        jsonSource(metadata),
      );
      return { outputDir: destination, title };
    });
  };
  return separate ? write() : withSharedGameAssets(game, write);
}

export function jsonSource(data) {
  return JSON.stringify(data, null, 2) + "\n";
}

export async function findWebExport(path) {
  const source = resolve(path);
  for (const directory of [source, join(source, "web")]) {
    const marker = join(directory, "browser-game.json");
    if (!(await details(marker))?.isFile()) continue;
    const metadata = JSON.parse(await readFile(marker, "utf8"));
    if (
      !["separate", "combined"].includes(metadata.layout) ||
      (metadata.layout === "combined" && basename(directory) !== "web")
    ) {
      throw new Error(`Invalid web export layout: ${marker}`);
    }
    return { directory, metadata };
  }
  throw new Error(`NScripter web export was not found: ${source}`);
}
