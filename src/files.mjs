import { copyFile, lstat, mkdir, readdir, rm, stat } from "node:fs/promises";
import { dirname, extname, join, relative, resolve, sep } from "node:path";

import { ARCHIVE_EXTENSIONS } from "./constants.mjs";

export async function details(path) {
  try {
    return await stat(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  }
}

export function isArchivePath(path) {
  return ARCHIVE_EXTENSIONS.has(extname(path).toLowerCase());
}

export function within(root, path) {
  return path === root || path.startsWith(root + sep);
}

export function webPath(root, path) {
  return relative(root, path).split(sep).join("/");
}

export async function listFiles(root, { skip = () => false } = {}) {
  const files = [];
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    const path = join(root, entry.name);
    if (skip(entry.name, path)) continue;
    if (entry.isDirectory()) files.push(...(await listFiles(path, { skip })));
    if (entry.isFile()) files.push(path);
  }
  return files;
}

export async function copyPath(source, destination) {
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(source, destination);
}

export async function newOutput(path, write) {
  const destination = resolve(path);
  await mkdir(dirname(destination), { recursive: true });
  try {
    await mkdir(destination);
  } catch (error) {
    if (error.code === "EEXIST")
      throw new Error(`Output folder already exists: ${destination}`);
    throw error;
  }
  try {
    return await write(destination);
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}

export async function noOutput(path) {
  const exists = await lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (exists) throw new Error(`Output already exists: ${path}`);
}
