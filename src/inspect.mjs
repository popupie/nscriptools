import { lstat, readFile, readdir } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import iconv from "iconv-lite";

import {
  ARCHIVE_EXTENSIONS,
  COMBINED_GAME_DIR,
  SCRIPT_NAMES,
  WEB_SCRIPT_NAMES,
} from "./constants.mjs";
import { COMPRESSION_NAMES } from "./archive/compression.mjs";
import { readArchive } from "./archive/archive.mjs";
import { details, isArchivePath } from "./files.mjs";

function describeScript(bytes, name) {
  if (name === "nscript.dat")
    bytes = Buffer.from(bytes.map((byte) => byte ^ 0x84));
  const utf8 =
    name.endsWith(".utf") ||
    /^\s*;.*(?:utf-8|mode=utf8)/iu.test(bytes.toString("latin1")) ||
    bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]));
  const text = utf8 ? bytes.toString("utf8") : iconv.decode(bytes, "cp932");
  const verified = /^\s*\*define\b/imu.test(text);
  return {
    verified,
    encoding: utf8 ? "utf8" : "sjis",
    title: /^\s*caption\s+"([^"\r\n]+)"/imu.exec(text)?.[1],
    resolution: /^\s*;\$[^\r\n]*?S(\d+),(\d+)/imu
      .exec(text)
      ?.slice(1)
      .join(" x "),
  };
}

export async function findGame(sourcePath) {
  const path = resolve(sourcePath);
  const info = await details(path);
  const root = info?.isDirectory() ? path : dirname(path);
  if (
    !info ||
    (!info.isDirectory() && extname(path).toLowerCase() !== ".exe")
  ) {
    throw new Error(`Choose a game folder or EXE: ${path}`);
  }
  const game = await readGameDirectory(root);
  if (info.isDirectory() && !game.script) {
    const nativeRoot = join(root, COMBINED_GAME_DIR);
    const nativeDir = await lstat(nativeRoot).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (nativeDir?.isDirectory()) {
      const nativeGame = await readGameDirectory(nativeRoot);
      if (nativeGame.scriptInfo?.verified)
        return { ...nativeGame, container: root };
    }
  }
  if (game.script && basename(root) === COMBINED_GAME_DIR) {
    const container = dirname(root);
    const marker = join(container, "web", "browser-game.json");
    if ((await details(marker))?.isFile()) {
      const metadata = JSON.parse(await readFile(marker, "utf8"));
      if (
        metadata.engine === "nscripter" &&
        metadata.layout === "combined" &&
        metadata.assetRoot === COMBINED_GAME_DIR
      )
        return { ...game, container };
    }
  }
  return game;
}

async function readGameDirectory(root) {
  const entries = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right, "en", { numeric: true }));
  const script = SCRIPT_NAMES.map((name) =>
    entries.find((entry) => entry.toLowerCase() === name),
  ).find(Boolean);
  const executables = entries.filter(
    (name) => /\.exe$/iu.test(name) && !/^unins\d*\.exe$/iu.test(name),
  );
  const archives = entries.filter((name) =>
    ARCHIVE_EXTENSIONS.has(extname(name).toLowerCase()),
  );
  for (const folder of ["patch"]) {
    const patch = join(root, folder);
    if (!(await details(patch))?.isDirectory()) continue;
    for (const entry of await readdir(patch, { withFileTypes: true })) {
      if (entry.isFile() && isArchivePath(entry.name))
        archives.push(`${folder}/${entry.name}`);
    }
  }
  if (!script) return { root, script, executables, archives };
  const marker = script.toLowerCase();
  const readable = WEB_SCRIPT_NAMES.includes(marker) || marker.endsWith(".utf");
  const scriptInfo = readable
    ? describeScript(await readFile(join(root, script)), marker)
    : { verified: false };
  return { root, script, scriptInfo, executables, archives };
}

export async function inspectPath(sourcePath) {
  const path = resolve(sourcePath);
  if (isArchivePath(path) && (await details(path))?.isFile()) {
    return { path, archives: [await inspectArchive(path)] };
  }
  const game = await findGame(path);
  return {
    path,
    game,
    archives: await Promise.all(
      game.archives.map((name) => inspectArchive(join(game.root, name))),
    ),
  };
}

async function inspectArchive(path) {
  try {
    return await readArchive(path);
  } catch (error) {
    return { path, supported: false, error: error.message };
  }
}

export function formatInspection(result) {
  const lines = [`Path: ${result.path}`];
  const { game } = result;
  if (game) {
    const engine = game.scriptInfo?.verified
      ? "NScripter family"
      : game.script || game.archives.length
        ? "Possible NScripter family"
        : "Unknown";
    lines.push(`Engine: ${engine}`, `Script: ${game.script ?? "None found"}`);
    if (game.scriptInfo?.title) lines.push(`Title: ${game.scriptInfo.title}`);
    if (game.scriptInfo?.resolution)
      lines.push(`Resolution: ${game.scriptInfo.resolution}`);
    if (game.executables.length)
      lines.push(`Executables: ${game.executables.join(", ")}`);
  }
  for (const archive of result.archives) {
    const name = game
      ? archive.path.slice(game.root.length + 1)
      : basename(archive.path);
    lines.push(`Archive: ${name}`);
    if (archive.error) {
      lines.push(`  Unpack: ${archive.error}`);
      continue;
    }
    const methods = [
      ...new Set(archive.entries.map(({ compression }) => compression)),
    ].map((code) => COMPRESSION_NAMES.get(code) ?? `Unknown (${code})`);
    lines.push(
      `  Format: ${archive.format.toUpperCase()}`,
      `  Files: ${archive.entries.length}`,
      `  Compression: ${methods.join(", ") || "None"}`,
      `  Unpack: ${archive.supported ? "Supported" : "Unsupported"}`,
    );
  }
  return lines.join("\n");
}
