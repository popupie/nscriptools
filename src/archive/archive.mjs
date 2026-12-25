import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import { pipeline } from "node:stream/promises";

import { COMPRESSION_NAMES, decompress } from "./compression.mjs";
import { decodeName, encodeName, safeArchiveName } from "./text.mjs";

const MAX_HEADER = 32 * 1024 * 1024;
const UINT32_MAX = 0xffffffff;
const EXTENSION_COMPRESSION = new Map([
  [".spb", 1],
  [".nbz", 4],
]);

async function readBytes(file, size, offset) {
  const bytes = Buffer.allocUnsafe(size);
  let position = 0;
  while (position < size) {
    const { bytesRead } = await file.read(
      bytes,
      position,
      size - position,
      offset + position,
    );
    if (bytesRead === 0) throw new Error("Archive ended early.");
    position += bytesRead;
  }
  return bytes;
}

function readEntries(header, format, fileSize) {
  const ns2 = format === "ns2";
  const nsa = format === "nsa";
  const count = ns2 ? undefined : header.readUInt16BE();
  let position = ns2 ? 4 : 6;
  let dataOffset = header.length;
  const entries = [];
  while (ns2 ? header[position] === 34 : entries.length < count) {
    const start = position + Number(ns2);
    const end = header.indexOf(ns2 ? 34 : 0, start);
    const length = ns2 ? 4 : nsa ? 13 : 8;
    if (end < 0 || end - start > 255 || end + 1 + length > header.length) {
      throw new Error("Invalid archive entry header.");
    }
    const path = safeArchiveName(decodeName(header.subarray(start, end)));
    position = end + 1;
    const compression =
      (nsa ? header[position++] : 0) ||
      EXTENSION_COMPRESSION.get(extname(path).toLowerCase()) ||
      0;
    const offset = ns2
      ? dataOffset
      : header.length + header.readUInt32BE(position);
    if (!ns2) position += 4;
    const packedSize = ns2
      ? header.readUInt32LE(position)
      : header.readUInt32BE(position);
    position += 4;
    const size = nsa ? header.readUInt32BE(position) : packedSize;
    if (nsa) position += 4;
    if (offset + packedSize > fileSize)
      throw new Error(`Archive entry is out of bounds: ${path}`);
    if (ns2) dataOffset += packedSize;
    entries.push({ path, compression, offset, packedSize, size });
  }
  if (position + Number(ns2) > header.length)
    throw new Error("Invalid archive header length.");
  return entries;
}

export async function readArchive(path) {
  const format = extname(path).slice(1).toLowerCase();
  if (!["nsa", "sar", "ns2"].includes(format)) {
    throw new Error(`Unsupported archive format: ${path}`);
  }
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const start = await readBytes(file, format === "ns2" ? 4 : 6, 0);
    const base =
      format === "ns2" ? start.readUInt32LE() : start.readUInt32BE(2);
    if (base < start.length || base > size || base > MAX_HEADER) {
      throw new Error("Invalid archive header length.");
    }
    const entries = readEntries(await readBytes(file, base, 0), format, size);
    return {
      path,
      format,
      entries,
      supported: entries.every(({ compression }) =>
        COMPRESSION_NAMES.has(compression),
      ),
    };
  } catch (error) {
    throw new Error(`${path}: ${error.message}`, { cause: error });
  } finally {
    await file.close();
  }
}

export async function extractEntry(
  archive,
  entry,
  destination,
  { looseGame = false } = {},
) {
  const compressedLooseFile =
    looseGame &&
    EXTENSION_COMPRESSION.get(extname(entry.path).toLowerCase()) ===
      entry.compression;
  const decode = entry.compression && !compressedLooseFile;
  await mkdir(dirname(destination), { recursive: true });
  if (!decode && entry.packedSize) {
    await pipeline(
      createReadStream(archive.path, {
        start: entry.offset,
        end: entry.offset + entry.packedSize - 1,
      }),
      createWriteStream(destination, { flags: "wx" }),
    );
    return;
  }
  let bytes = Buffer.alloc(0);
  if (decode) {
    const file = await open(archive.path, "r");
    try {
      if (entry.packedSize > 256 * 1024 * 1024)
        throw new Error("Compressed files can be at most 256 MiB.");
      bytes = await decompress(
        await readBytes(file, entry.packedSize, entry.offset),
        entry,
      );
    } catch (error) {
      throw new Error(`Could not unpack ${entry.path}: ${error.message}`, {
        cause: error,
      });
    } finally {
      await file.close();
    }
  }
  await writeFile(destination, bytes, { flag: "wx" });
}

export async function writeArchive(destination, format, files) {
  const ns2 = format === "ns2";
  const nsa = format === "nsa";
  if (!ns2 && files.length > 65535)
    throw new Error("This format can hold at most 65535 files.");
  const entries = [];
  const seen = new Set();
  let offset = 0;
  for (const { path, name } of files) {
    const safeName = safeArchiveName(name);
    const key = safeName.normalize("NFC").toLowerCase();
    if (seen.has(key)) throw new Error(`Duplicate archive name: ${safeName}`);
    seen.add(key);
    const bytes = encodeName(safeName.replaceAll("/", "\\"));
    const { size } = await stat(path);
    if (offset + size > UINT32_MAX)
      throw new Error("Archives can hold at most 4 GiB of file data.");
    const header = Buffer.alloc(bytes.length + (ns2 ? 6 : nsa ? 14 : 9));
    bytes.copy(header, ns2 ? 1 : 0);
    if (ns2) {
      header[0] = 34;
      header[bytes.length + 1] = 34;
      header.writeUInt32LE(size, bytes.length + 2);
    } else {
      const start = bytes.length + (nsa ? 2 : 1);
      header.writeUInt32BE(offset, start);
      header.writeUInt32BE(size, start + 4);
      if (nsa) header.writeUInt32BE(size, start + 8);
    }
    entries.push(header);
    offset += size;
  }

  const start = Buffer.alloc(ns2 ? 4 : 6);
  const base =
    start.length +
    entries.reduce((sum, entry) => sum + entry.length, 0) +
    Number(ns2);
  if (base > MAX_HEADER) throw new Error("Archive header is too large.");
  if (ns2) start.writeUInt32LE(base);
  else {
    start.writeUInt16BE(files.length);
    start.writeUInt32BE(base, 2);
  }
  await mkdir(dirname(destination), { recursive: true });
  const output = createWriteStream(destination, { flags: "wx" });
  let created = false;
  output.once("open", () => {
    created = true;
  });
  try {
    async function* contents() {
      yield start;
      yield* entries;
      if (ns2) yield Buffer.from([0]);
      for (const { path } of files) yield* createReadStream(path);
    }
    await pipeline(contents(), output);
    if ((await stat(destination)).size !== base + offset) {
      throw new Error("Input size changed while packing.");
    }
  } catch (error) {
    if (created) await rm(destination, { force: true });
    throw error;
  }
}
