import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { withCombinedGame } from "./combined.mjs";
import {
  COMBINED_ASSET_BASE,
  COMBINED_GAME_DIR,
  WEB_EXPORT_VERSION,
} from "./constants.mjs";
import { details, isArchivePath, noOutput } from "./files.mjs";
import {
  loadRuntime,
  runtimeOutput,
  RUNTIME_VERSION,
  TEXT_HOOK_TAG,
} from "./runtime.mjs";
import { findWebExport, jsonSource } from "./web.mjs";
import {
  ARCHIVE_ASSETS_DIR,
  archiveWebAssets,
  fileUrl,
  sharedWebSources,
  webArchiveSources,
  webFile,
} from "./web-assets.mjs";
import { findGame } from "./inspect.mjs";

export async function migrateWebExport({ exportDir }) {
  const { directory, metadata } = await findWebExport(exportDir);
  const combined = metadata.layout === "combined";
  const container = dirname(directory);
  const nativeRoot = join(container, COMBINED_GAME_DIR);
  const source =
    metadata.assetRoot === COMBINED_GAME_DIR ? nativeRoot : container;
  const game = combined ? await findGame(source) : undefined;
  if (game && !game.scriptInfo?.verified)
    throw new Error(
      "The combined export needs its original NScripter game folder.",
    );
  const needsNativeLayout =
    combined &&
    (game.root !== nativeRoot || metadata.assetRoot !== COMBINED_GAME_DIR);
  const oldAssets = join(directory, ARCHIVE_ASSETS_DIR);
  const legacyAssets =
    combined && (await details(oldAssets))?.isDirectory()
      ? oldAssets
      : undefined;
  const previousVersion = metadata.exportVersion ?? metadata.version;
  if (!/^\d{4}\.\d{2}\.\d{2}(?:\.[1-9]\d*)?$/u.test(previousVersion)) {
    throw new Error("Invalid web export version.");
  }
  // Existing .1 exports migrate back to the consolidated version.
  if (
    previousVersion.localeCompare(WEB_EXPORT_VERSION, "en", { numeric: true }) >
    0
  ) {
    throw new Error("Use a newer version of nscriptools.");
  }
  // Older exports only carry `version`. Rewrite them once so the export uses
  // the current metadata shape instead of skipping the migration forever.
  const needsMetadataRefresh =
    !("exportVersion" in metadata) || metadata.hookText !== true;
  const hookPath = join(directory, "text-hook.js");
  const hookBytes = await details(hookPath).then((isFile) =>
    isFile?.isFile() ? readFile(hookPath) : undefined,
  );
  const currentHook = await readFile(
    new URL("./browser/text-hook.js", import.meta.url),
  );
  const htmlPath = join(directory, "index.html");
  if (
    previousVersion === WEB_EXPORT_VERSION &&
    !needsMetadataRefresh &&
    !needsNativeLayout &&
    !game?.archives.length &&
    !legacyAssets &&
    hookBytes &&
    hookBytes.equals(currentHook) &&
    (await details(htmlPath))?.isFile() &&
    (await readFile(htmlPath, "utf8")).includes(TEXT_HOOK_TAG)
  ) {
    return {
      migrated: false,
      outputDir: directory,
      version: WEB_EXPORT_VERSION,
    };
  }

  const manifestPath = join(directory, "onsyuri_index.json");
  const manifest = await readFile(manifestPath, "utf8");
  const index = JSON.parse(manifest);
  if (
    !Array.isArray(index.args) ||
    !Array.isArray(index.files) ||
    typeof index.gamedir !== "string" ||
    typeof index.savedir !== "string"
  ) {
    throw new Error("Invalid web export manifest.");
  }
  const runtime = await loadRuntime();
  const updates = await runtimeOutput(runtime);
  const write = (native) =>
    updateExport({
      directory,
      metadata,
      manifestPath,
      manifest,
      index,
      updates,
      game: native,
    });
  if (combined)
    await withCombinedGame({ ...game, legacyAssets }, container, write);
  else await write();
  return {
    migrated: true,
    outputDir: directory,
    previousVersion,
    version: WEB_EXPORT_VERSION,
  };
}

async function updateExport({
  directory,
  metadata,
  manifestPath,
  manifest,
  index,
  updates,
  game,
}) {
  const staging = join(directory, ".nscriptertools-migrate");
  try {
    await mkdir(staging);
  } catch (error) {
    if (error.code === "EEXIST")
      throw new Error("This export is already being updated.");
    throw error;
  }
  const replaced = [];
  let keepStaging = false;
  try {
    const current = await findWebExport(directory);
    if (
      JSON.stringify(current.metadata) !== JSON.stringify(metadata) ||
      (await readFile(manifestPath, "utf8")) !== manifest
    ) {
      throw new Error("The export changed. Run the update again.");
    }
    if (game) {
      const oldAssets = join(directory, ARCHIVE_ASSETS_DIR);
      const sources = await sharedWebSources(game.root, directory);
      const font = index.files.find(
        ({ path }) => path.toLowerCase() === "default.ttf",
      );
      const nativeFont = sources.find(
        ({ name }) => name.toLowerCase() === "default.ttf",
      );
      const shared = sources
        .filter(
          ({ name }) =>
            !isArchivePath(name) && name.toLowerCase() !== "default.ttf",
        )
        .map(({ name }) =>
          webFile({ path: name, url: fileUrl(COMBINED_ASSET_BASE, name) }),
        );
      if (
        typeof font?.url === "string" &&
        !font.url.startsWith("../") &&
        !font.url.startsWith(`${ARCHIVE_ASSETS_DIR}/`)
      ) {
        shared.push(font);
      } else if (nativeFont) {
        shared.push(
          webFile({
            path: "default.ttf",
            url: fileUrl(COMBINED_ASSET_BASE, nativeFont.name),
          }),
        );
      }
      const paths = new Set(
        shared.map(({ path }) => path.normalize("NFC").toLowerCase()),
      );
      for (const { path } of index.files) {
        if (
          isArchivePath(path) ||
          paths.has(path.normalize("NFC").toLowerCase())
        )
          continue;
        throw new Error(
          `Cannot migrate the combined export without the original asset: ${path}`,
        );
      }
      index.files = shared;
      index.lazyload = true;
      if ((await details(oldAssets))?.isDirectory())
        updates.set(ARCHIVE_ASSETS_DIR, null);
    }
    if (
      index.lazyload !== true ||
      index.files.some(({ path }) => isArchivePath(path))
    ) {
      const assets = join(staging, ARCHIVE_ASSETS_DIR);
      const files = await webArchiveSources(
        index.files,
        directory,
        metadata.layout,
      );
      index.files = await archiveWebAssets(files, assets);
      index.lazyload = true;
      if ((await details(assets))?.isDirectory()) {
        await noOutput(join(directory, ARCHIVE_ASSETS_DIR));
        updates.set(ARCHIVE_ASSETS_DIR, undefined);
      }
    }
    if (!index.args.includes("--debug:1")) index.args.push("--debug:1");
    updates.set("onsyuri_index.json", jsonSource(index));
    updates.set(
      "browser-game.json",
      jsonSource({
        ...metadata,
        engine: "nscripter",
        ...(game && { assetRoot: COMBINED_GAME_DIR }),
        version: undefined,
        exportVersion: WEB_EXPORT_VERSION,
        runtime: `Onscripter-Yuri ${RUNTIME_VERSION}`,
        hookText: true,
      }),
    );
    for (const [name, bytes] of updates) {
      if (bytes !== undefined && bytes !== null)
        await writeFile(join(staging, name), bytes);
      const path = join(directory, name);
      const backup = join(staging, `backup-${name}`);
      const existed = Boolean(await details(path));
      if (existed) await rename(path, backup);
      replaced.push({ path, backup, existed });
      if (bytes !== null) await rename(join(staging, name), path);
    }
  } catch (error) {
    try {
      for (const { path, backup, existed } of replaced.reverse()) {
        if (existed) {
          await rm(path, { recursive: true, force: true });
          await rename(backup, path);
        } else await rm(path, { recursive: true, force: true });
      }
    } catch (failure) {
      keepStaging = true;
      throw new AggregateError(
        [error, failure],
        "Could not restore the export. The backup is in .nscriptertools-migrate.",
      );
    }
    throw error;
  } finally {
    if (!keepStaging) await rm(staging, { recursive: true, force: true });
  }
}
