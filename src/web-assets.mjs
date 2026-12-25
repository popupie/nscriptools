import { basename, dirname, join, resolve } from "node:path";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
} from "node:fs/promises";

import { extractEntry, readArchive } from "./archive/archive.mjs";
import { SCRIPT_NAMES } from "./constants.mjs";
import {
  details,
  isArchivePath,
  listFiles,
  webPath,
  within,
} from "./files.mjs";

export const ARCHIVE_ASSETS_DIR = "archive-assets";

function pathKey(path) {
  return path.normalize("NFC").toLowerCase();
}

function archivePriority(path) {
  return /^patch\//iu.test(path)
    ? 0
    : /\.sar$/iu.test(path)
      ? 1
      : /\.ns2$/iu.test(path)
        ? 2
        : 3;
}

export function skipWebFile(name) {
  return (
    name.startsWith(".") ||
    /\.(?:exe|dll|sav|lnk|___)$/iu.test(name) ||
    /^(?:unins\d+\.(?:dat|msg)|envdata|kidoku\.dat|save\d+\.dat)$/iu.test(name)
  );
}

export function fileUrl(prefix, path) {
  return prefix + path.split("/").map(encodeURIComponent).join("/");
}

function isStartupFile(path) {
  const name = path.toLowerCase();
  return (
    name === "default.ttf" ||
    SCRIPT_NAMES.includes(name) ||
    /^\d{1,4}\.txt$/u.test(name)
  );
}

export function webFile({ path, url }) {
  return isStartupFile(path)
    ? { path: path.toLowerCase(), url, lazyload: false }
    : { path, url };
}

export async function archiveWebAssets(files, directory) {
  const loose = files.filter(({ path }) => !isArchivePath(path));
  const names = new Set(loose.map(({ path }) => pathKey(path)));
  const archives = files.filter(({ path }) => isArchivePath(path));
  archives.sort(
    (left, right) =>
      archivePriority(left.path) - archivePriority(right.path) ||
      left.path.localeCompare(right.path, "en", { numeric: true }),
  );
  const entries = [];
  for (const { source } of archives) {
    const archive = await readArchive(source);
    if (!archive.supported)
      throw new Error(`Archive uses unsupported compression: ${source}`);
    for (const entry of archive.entries) {
      // The runtime chooses its script and font from loose files at startup.
      if (
        isStartupFile(entry.path) ||
        isArchivePath(entry.path) ||
        entry.path.split("/").some(skipWebFile) ||
        names.has(pathKey(entry.path))
      )
        continue;
      names.add(pathKey(entry.path));
      await extractEntry(archive, entry, join(directory, entry.path), {
        looseGame: true,
      });
      entries.push({
        path: entry.path,
        url: fileUrl(`${ARCHIVE_ASSETS_DIR}/`, entry.path),
      });
    }
  }
  return [...loose, ...entries].map(webFile);
}

export async function findArchivedFont({ root, archives }) {
  const ordered = archives
    .map((name) => ({ name, path: join(root, name) }))
    .sort(
      (left, right) =>
        archivePriority(left.name) - archivePriority(right.name) ||
        left.name.localeCompare(right.name, "en", { numeric: true }),
    );
  for (const { name, path } of ordered) {
    if (!(await details(path))?.isFile()) continue;
    const archive = await readArchive(path);
    if (!archive.supported)
      throw new Error(`Archive uses unsupported compression: ${path}`);
    for (const entry of archive.entries) {
      if (pathKey(entry.path) === "default.ttf") return { archive, entry };
    }
  }
  return undefined;
}

export async function withSharedGameAssets(
  { root, archives, legacyAssets },
  write,
) {
  const ordered = archives
    .map((name) => ({ name, path: join(root, name) }))
    .sort(
      (left, right) =>
        archivePriority(left.name) - archivePriority(right.name) ||
        left.name.localeCompare(right.name, "en", { numeric: true }),
    );
  const staging = join(root, ".nscriptools-unpack");
  await mkdir(staging);
  const moved = [];
  const created = [];
  const directories = new Map();
  let keepStaging = false;

  async function entriesIn(directory) {
    if (!directories.has(directory)) {
      const entries = await readdir(directory, { withFileTypes: true });
      const names = new Map(
        entries.map((entry) => [
          pathKey(entry.name),
          {
            name: entry.name,
            directory: entry.isDirectory(),
            file: entry.isFile(),
          },
        ]),
      );
      directories.set(directory, names);
    }
    return directories.get(directory);
  }

  async function unpack(name, extract) {
    const parts = name.split("/");
    if (["web", ".nscriptools-unpack"].includes(pathKey(parts[0])))
      throw new Error(`Archive entry conflicts with the export: ${name}`);
    const filename = parts.pop();
    let directory = root;
    for (const part of parts) {
      const entries = await entriesIn(directory);
      const existing = entries.get(pathKey(part));
      if (existing && !existing.directory)
        throw new Error(
          `Archive entry needs a directory: ${join(directory, part)}`,
        );
      const next = join(directory, existing?.name ?? part);
      if (!existing) {
        await mkdir(next);
        created.push({ path: next, directory: true });
        entries.set(pathKey(part), { name: part, directory: true });
      }
      directory = next;
    }
    const entries = await entriesIn(directory);
    const existing = entries.get(pathKey(filename));
    if (existing && !existing.file)
      throw new Error(`Archive entry conflicts with an existing path: ${name}`);
    if (existing) return;
    const path = join(directory, filename);
    const extracted = join(staging, "entry");
    await extract(extracted);
    await copyFile(extracted, path, constants.COPYFILE_EXCL);
    created.push({ path });
    await rm(extracted);
    entries.set(pathKey(filename), { name: filename, file: true });
  }

  try {
    const sources = [];
    const realRoot = await realpath(root);
    for (const { path } of ordered) {
      if (
        !(await lstat(path)).isFile() ||
        !within(realRoot, await realpath(path))
      )
        throw new Error(
          `Archive must be a regular file in the game folder: ${path}`,
        );
      const archive = await readArchive(path);
      if (!archive.supported)
        throw new Error(`Archive uses unsupported compression: ${path}`);
      sources.push(archive);
    }
    for (const archive of sources) {
      for (const entry of archive.entries) {
        await unpack(entry.path, (path) =>
          extractEntry(archive, entry, path, { looseGame: true }),
        );
      }
    }
    if (legacyAssets) {
      if (!(await lstat(legacyAssets)).isDirectory())
        throw new Error(
          `Expected a regular archive assets folder: ${legacyAssets}`,
        );
      for (const path of await listFiles(legacyAssets)) {
        await unpack(webPath(legacyAssets, path), (destination) =>
          copyFile(path, destination),
        );
      }
    }
    for (const { path } of sources) {
      const backup = join(staging, `archive-${moved.length}`);
      await rename(path, backup);
      moved.push({ path, backup });
    }
    return await write();
  } catch (error) {
    try {
      for (const { path, backup } of moved.reverse())
        await rename(backup, path);
      for (const { path, directory } of created.reverse()) {
        if (directory) await rmdir(path);
        else await rm(path);
      }
    } catch (failure) {
      keepStaging = true;
      throw new AggregateError(
        [error, failure],
        `Could not restore the game folder. Recovery files are in ${staging}.`,
      );
    }
    throw error;
  } finally {
    if (!keepStaging) await rm(staging, { recursive: true, force: true });
  }
}

export async function sharedWebSources(root) {
  return (
    await listFiles(root, {
      skip: (name, path) => path === join(root, "web") || skipWebFile(name),
    })
  ).map((path) => ({ path, name: webPath(root, path) }));
}

export async function webArchiveSources(files, directory, layout) {
  const combined = layout === "combined";
  const root = await realpath(combined ? dirname(directory) : directory);
  const base = combined
    ? `https://local/${encodeURIComponent(basename(directory))}/`
    : "https://local/";
  return Promise.all(
    files.map(async (file) => {
      if (!isArchivePath(file.path)) return file;
      const url = new URL(file.url, base);
      if (url.origin !== "https://local")
        throw new Error(`Archive must be a local file: ${file.path}`);
      const source = await realpath(
        resolve(root, `.${decodeURIComponent(url.pathname)}`),
      );
      if (!within(root, source))
        throw new Error(`Archive is outside the game folder: ${file.path}`);
      return { ...file, source };
    }),
  );
}
