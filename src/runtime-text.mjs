import { createHash } from "node:crypto";

const RUNTIME_HASH =
  "9d295d8f7d88d4c3a58e92928fe5da2d5402af4e6b4c0bbed414c7f5aa061f96";

function leb128(value, signed = false) {
  const bytes = [];
  let done;
  do {
    const byte = value & 0x7f;
    value = signed ? value >> 7 : value >>> 7;
    const negative = Boolean(byte & 0x40);
    done = signed
      ? (value === 0 && !negative) || (value === -1 && negative)
      : value === 0;
    bytes.push(done ? byte : byte | 0x80);
  } while (!done);
  return bytes;
}

function readLength(bytes, offset) {
  let size = 0;
  let shift = 0;
  let byte;
  do {
    byte = bytes[offset++];
    size += (byte & 0x7f) * 2 ** shift;
    shift += 7;
  } while (byte & 0x80);
  return { size, offset };
}

const local = (index) => [0x20, ...leb128(index)];
const constant = (value) => [0x41, ...leb128(value, true)];
const address = (index, offset) => [...local(index), ...constant(offset), 0x6a];

function send(event, ...args) {
  // _fd_write has three i32 parameters after the descriptor. The JS wrapper
  // handles these private negative descriptors before calling the real writer.
  // Asyncify global 2 must be zero so a resumed draw does not emit twice.
  return Buffer.from([
    0x23,
    2,
    0x45,
    0x04,
    0x40,
    ...constant(event),
    ...[0, 1, 2].flatMap((index) => args[index] ?? constant(0)),
    0x10,
    ...leb128(138),
    0x1a,
    0x0b,
  ]);
}

// Offsets in the official Onscripter-Yuri 0.7.6 web build. The hash guards both
// the instruction addresses and the FontInfo/SDL layout used by the browser.
const patches = [
  [0x933e, [[0x9343, send(-10, local(0))]]], // SDL_FreeSurface
  [
    0xdea7,
    [
      // ONScripter::flushDirect, immediately before SDL_RenderPresent
      [0xe1b4, send(-6, local(0))],
    ],
  ],
  [
    0x1c478,
    [
      // SDL_UpperBlit, with both clipped rectangles on the stack
      [0x1c867, send(-11, local(0), local(2), local(3))],
    ],
  ],
  [0x302c4, [[0x302c9, send(-5, local(0))]]], // AnimationInfo::fill
  [
    0x414f6,
    [
      // ONScripter::drawChar, with drawGlyph inlined
      [0x41a2c, send(-1, local(14), local(2), local(6))], // Unicode, font, cache
      [0x42165, send(-2, address(10, 60), local(5), local(0))], // SDL_Rect, surface, engine
    ],
  ],
  [
    0x4a5a0,
    [
      // AnimationInfo::blendOnSurface, after alpha and clipping checks
      [0x4a685, send(-4, local(0), local(1), address(6, 32))],
    ],
  ],
  [0x8273b, [[0x82740, send(-5, local(0))]]], // AnimationInfo::deleteSurface
  [0xc60ff, [[0xc6184, send(-8, local(0))]]], // ONScripter::leaveSystemCall
  [
    0xca61d,
    [
      // ONScripter::refreshSurface, before painting the clipped region
      [0xca6e8, send(-3, local(0), local(1), local(5))],
    ],
  ],
  [
    0x1242c0,
    [
      // ONScripter::executeSystemCall, before saving the live text surface
      [0x1243cd, send(-7, local(0))],
    ],
  ],
  [
    0x212c45,
    [
      // ONScripter::logspCommand, after creating the history sprite
      [0x213167, send(-9, local(3))],
    ],
  ],
];

export function hookRuntimeText(wasm) {
  if (createHash("sha256").update(wasm).digest("hex") !== RUNTIME_HASH)
    throw new Error(
      "The text hook requires the official Onscripter-Yuri 0.7.6 web build.",
    );

  let section = 8;
  while (wasm[section] !== 10) {
    const { offset, size } = readLength(wasm, section + 1);
    section = offset + size;
  }
  const { offset, size } = readLength(wasm, section + 1);
  const end = offset + size;
  const parts = [];
  let previous = offset;
  for (const [start, sites] of patches) {
    const body = readLength(wasm, start);
    const bodyEnd = body.offset + body.size;
    parts.push(wasm.subarray(previous, start));
    const inserted = sites.reduce((sum, [, code]) => sum + code.length, 0);
    parts.push(Buffer.from(leb128(body.size + inserted)));
    let from = body.offset;
    for (const [at, code] of sites) {
      parts.push(wasm.subarray(from, at), code);
      from = at;
    }
    parts.push(wasm.subarray(from, bodyEnd));
    previous = bodyEnd;
  }
  parts.push(wasm.subarray(previous, end));
  const content = Buffer.concat(parts);
  const instrumented = Buffer.concat([
    wasm.subarray(0, section + 1),
    Buffer.from(leb128(content.length)),
    content,
    wasm.subarray(end),
  ]);
  if (!WebAssembly.validate(instrumented))
    throw new Error(
      "Could not install the mandatory Onscripter-Yuri text hook.",
    );
  return instrumented;
}
