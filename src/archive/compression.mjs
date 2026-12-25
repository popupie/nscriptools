import { execFile } from "node:child_process";

export const COMPRESSION_NAMES = new Map([
  [0, "None"],
  [1, "SPB"],
  [2, "LZSS"],
  [4, "NBZ"],
]);
const MAX_ENTRY_SIZE = 256 * 1024 * 1024;

function checkSize(size) {
  if (size > MAX_ENTRY_SIZE)
    throw new Error("Compressed files can expand to at most 256 MiB.");
}

function bitReader(input, offset = 0) {
  let position = offset * 8;
  return (width) => {
    if (position + width > input.length * 8)
      throw new Error("Compressed file ended early.");
    let value = 0;
    for (let count = 0; count < width; count += 1) {
      value =
        (value << 1) | ((input[position >> 3] >> (7 - (position & 7))) & 1);
      position += 1;
    }
    return value;
  };
}

function decodeSpb(input) {
  if (input.length < 4) throw new Error("SPB header ended early.");
  const width = input.readUInt16BE(0);
  const height = input.readUInt16BE(2);
  if (width === 0 || height === 0) throw new Error("Invalid SPB image size.");
  const stride = Math.ceil((width * 3) / 4) * 4;
  const size = 54 + stride * height;
  checkSize(size);
  const bmp = Buffer.alloc(size);
  bmp.write("BM");
  bmp.writeUInt32LE(size, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(stride * height, 34);

  const readBits = bitReader(input, 4);
  const pixels = width * height;
  for (let channel = 0; channel < 3; channel += 1) {
    const plane = Buffer.allocUnsafe(pixels + 3);
    let value = readBits(8);
    plane[0] = value;
    for (let index = 1; index < pixels; index += 4) {
      const code = readBits(3);
      if (code === 0) {
        plane.fill(value, index, index + 4);
        continue;
      }
      const bits = code === 7 ? readBits(1) + 1 : code + 2;
      for (let item = 0; item < 4; item += 1) {
        const delta = readBits(bits);
        if (bits === 8) value = delta;
        else value += delta & 1 ? (delta >> 1) + 1 : -(delta >> 1);
        plane[index + item] = value;
      }
    }
    for (let y = 0; y < height; y += 1) {
      const row = 54 + (height - y - 1) * stride + channel;
      for (let x = 0; x < width; x += 1) {
        const column = y % 2 === 0 ? x : width - x - 1;
        bmp[row + column * 3] = plane[y * width + x];
      }
    }
  }
  return bmp;
}

function decodeLzss(input, size) {
  checkSize(size);
  const output = Buffer.allocUnsafe(size);
  const window = Buffer.alloc(256);
  const readBits = bitReader(input);
  let position = 239;
  let written = 0;
  while (written < size) {
    if (readBits(1)) {
      const value = readBits(8);
      output[written++] = value;
      window[position++ & 255] = value;
    } else {
      const start = readBits(8);
      const length = readBits(4) + 2;
      if (written + length > size)
        throw new Error("LZSS data exceeds its declared size.");
      for (let index = 0; index < length; index += 1) {
        const value = window[(start + index) & 255];
        output[written++] = value;
        window[position++ & 255] = value;
      }
    }
  }
  return output;
}

async function decodeNbz(input) {
  if (input.length < 7 || input.toString("ascii", 4, 7) !== "BZh") {
    throw new Error("Invalid NBZ header.");
  }
  const size = input.readUInt32BE(0);
  checkSize(size);
  const bytes = await new Promise((resolve, reject) => {
    const child = execFile(
      "bzip2",
      ["-dc"],
      {
        encoding: "buffer",
        maxBuffer: Math.max(size, 1),
      },
      (error, stdout) => {
        if (error?.code === "ENOENT")
          reject(new Error("Install bzip2 to unpack NBZ files."));
        else if (error)
          reject(new Error("Could not decompress NBZ data.", { cause: error }));
        else resolve(stdout);
      },
    );
    child.stdin.on("error", reject);
    child.stdin.end(input.subarray(4));
  });
  if (bytes.length !== size)
    throw new Error("NBZ data does not match its declared size.");
  return bytes;
}

export async function decompress(input, entry) {
  if (entry.compression === 1) return decodeSpb(input);
  if (entry.compression === 2) return decodeLzss(input, entry.size);
  if (entry.compression === 4) return decodeNbz(input);
  throw new Error(`Unknown compression type: ${entry.compression}`);
}
