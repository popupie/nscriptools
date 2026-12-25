import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import JSZip from "jszip";

import { WEB_EXPORT_VERSION } from "./constants.mjs";
import { details } from "./files.mjs";
import { hookRuntimeText } from "./runtime-text.mjs";

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
export const RUNTIME_VERSION = "0.7.6";
export const TEXT_HOOK_TAG = `<script src="text-hook.js?v=${WEB_EXPORT_VERSION}"></script>`;
const RUNTIME_FILES = ["onsyuri.html", "onsyuri.js", "onsyuri.wasm"];
const FONT_BASE =
  "https://raw.githubusercontent.com/google/fonts/295d98a7a0c17c68f1341eaeea354e7960ea70d3/ofl/notosansjp";
const DOWNLOADS = {
  runtime: {
    kind: "runtime",
    name: `onsyuri_v${RUNTIME_VERSION}_web.7z`,
    url: `https://github.com/YuriSizuku/OnscripterYuri/releases/download/v${RUNTIME_VERSION}/onsyuri_v${RUNTIME_VERSION}_web.7z`,
    checksum:
      "eaa35b6333a6c2caa8430f3554499b3e1b2e87a2f0b54401894adb7724e1e11f",
  },
  font: {
    kind: "fonts",
    name: "NotoSansJP.ttf",
    url: `${FONT_BASE}/NotoSansJP%5Bwght%5D.ttf`,
    checksum:
      "c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f",
  },
  license: {
    kind: "fonts",
    name: "NotoSansJP-OFL.txt",
    url: `${FONT_BASE}/OFL.txt`,
    checksum:
      "1c05c68c34f9708415aada51f17e1b0092d2cea709bf4a94cd38114f9e73d7d9",
  },
};

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function getCacheDir() {
  const override =
    process.env.NSCRIPTOOLS_CACHE ?? process.env.NSCRIPTERTOOLS_CACHE;
  return resolve(override ?? join(homedir(), ".cache", "nscriptools"));
}

function getCachePath(kind, name) {
  return join(getCacheDir(), kind, name);
}

async function download({ kind, name, url, checksum }) {
  const path = getCachePath(kind, name);
  if ((await details(path))?.isFile()) {
    const cachedBytes = await readFile(path);
    if (sha256(cachedBytes) === checksum) {
      process.stdout.write(`Using cached ${name}...\n`);
      return cachedBytes;
    }
  }
  process.stdout.write(`Downloading ${name}...\n`);
  let bytes;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(90_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    throw new Error(
      `Could not download ${name}. Use a local copy. ${error.message}`,
      { cause: error },
    );
  }
  if (sha256(bytes) !== checksum)
    throw new Error(`Download did not match its checksum: ${name}`);
  const staged = join(dirname(path), `.download-${process.pid}-${Date.now()}`);
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(staged, bytes);
    // A stale cache entry with the same name may exist; remove it first so
    // the rename works on platforms that cannot overwrite an existing file.
    await rm(path, { force: true }).catch(() => {});
    await rename(staged, path);
  } finally {
    await rm(staged, { force: true }).catch(() => {});
  }
  return bytes;
}

function runtimeEntries(paths) {
  for (const html of paths.filter(
    (path) => basename(path) === "onsyuri.html",
  )) {
    const base = html.slice(0, -basename(html).length);
    const files = RUNTIME_FILES.map((name) => base + name);
    if (files.every((path) => paths.includes(path))) return files;
  }
  throw new Error(
    "Runtime needs onsyuri.html, onsyuri.js, and onsyuri.wasm in one folder.",
  );
}

async function fromZip(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const files = runtimeEntries(
    Object.keys(zip.files).filter((path) => !zip.files[path].dir),
  );
  return Promise.all(files.map((path) => zip.files[path].async("nodebuffer")));
}

async function from7z(bytes) {
  const temporary = await mkdtemp(join(tmpdir(), "onsyuri-"));
  try {
    const archive = join(temporary, "runtime.7z");
    await writeFile(archive, bytes);
    const options = { encoding: "buffer", maxBuffer: 32 * 1024 * 1024 };
    let list;
    let extract;
    try {
      list = (await exec("bsdtar", ["-tf", archive])).stdout.split(/\r?\n/u);
      extract = (path) =>
        exec("bsdtar", ["-xOf", archive, "--", path], options);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      for (const command of ["7zz", "7z"]) {
        try {
          const result = await exec(command, ["l", "-slt", archive]);
          list = [...result.stdout.matchAll(/^Path = (.+)\r?$/gmu)].map(
            (match) => match[1],
          );
          extract = (path) =>
            exec(command, ["x", "-so", "-spd", archive, "--", path], options);
          break;
        } catch (failure) {
          if (failure.code !== "ENOENT") throw failure;
        }
      }
      if (!extract)
        throw new Error("Install bsdtar or 7-Zip to read the runtime archive.");
    }
    return await Promise.all(
      runtimeEntries(list).map(async (path) => (await extract(path)).stdout),
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function loadRuntime(runtimePath) {
  const source = runtimePath && resolve(runtimePath);
  if (source && (await details(source))?.isDirectory()) {
    return Promise.all(
      RUNTIME_FILES.map((name) => readFile(join(source, name))),
    );
  }
  const bytes = source
    ? await readFile(source)
    : await download(DOWNLOADS.runtime);
  if (bytes.subarray(0, 2).toString() === "PK") return fromZip(bytes);
  if (
    bytes
      .subarray(0, 6)
      .equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))
  ) {
    return from7z(bytes);
  }
  throw new Error("Use an Onscripter-Yuri ZIP, 7z file, or runtime folder.");
}

export async function loadDefaultFont() {
  // Games without their own default.ttf fall back to Noto Sans JP, cached
  // with the runtime under the same download directory.
  return Promise.all([download(DOWNLOADS.font), download(DOWNLOADS.license)]);
}

export async function runtimeOutput(runtime) {
  const [page, script, wasm] = runtime;
  let html = page.toString("utf8");
  let js = script.toString("utf8");
  html = html.replaceAll(
    "https://unpkg.com/jszip@3.10.1/dist/jszip.min.js",
    "jszip.min.js",
  );
  if (
    !html.includes("onsyuri_index.json") ||
    !html.includes("onsyuri.js") ||
    !wasm.subarray(0, 4).equals(Buffer.from([0, 97, 115, 109]))
  ) {
    throw new Error("The files do not match the Onscripter-Yuri web runtime.");
  }
  const jszip = join(dirname(require.resolve("jszip")), "..");
  const files = new Map([
    ["onsyuri.wasm", hookRuntimeText(wasm)],
    ["jszip.min.js", await readFile(join(jszip, "dist", "jszip.min.js"))],
    ["JSZip-LICENSE.txt", await readFile(join(jszip, "LICENSE.markdown"))],
    [
      "THIRD_PARTY_NOTICES.md",
      await readFile(new URL("../THIRD_PARTY_NOTICES.md", import.meta.url)),
    ],
  ]);
  const launch = "g_onsyuri_module.canvas =";
  if (
    !html.includes(launch) ||
    !html.includes("function fetch_file(") ||
    !/<\/head>/iu.test(html)
  ) {
    throw new Error(
      "Use an Onscripter-Yuri web runtime with on-demand file support.",
    );
  }
  html = html.replace(
    launch,
    [
      "fetch_file = nscriptoolsFetchAsset",
      "mount_game = nscriptoolsMountGame(mount_game)",
      launch,
    ].join("\n            "),
  );
  html = html.replace(
    /<\/head>/iu,
    '<script src="asset-loader.js"></script>\n</head>',
  );
  files.set(
    "asset-loader.js",
    await readFile(new URL("./browser/asset-loader.js", import.meta.url)),
  );
  const write = "function _fd_write(fd,iov,iovcnt,pnum){";
  const initialized = "await onsyuri(g_onsyuri_module);";
  if (!js.includes(write) || !html.includes(initialized)) {
    throw new Error("Use Onscripter-Yuri 0.7.6 to hook text.");
  }
  js = js.replace(
    write,
    `${write}
if (fd >= -11 && fd <= -1) {
  globalThis.nscriptoolsTextDraw(fd,iov,iovcnt,pnum,HEAPU8);
  return 0;
}
if (fd === 1 && globalThis.nscriptoolsTextBytes)
  globalThis.nscriptoolsTextBytes(iov,iovcnt,HEAPU8,HEAPU32);`,
  );
  html = html.replace(
    initialized,
    `${initialized}
                await nscriptoolsLoadTextFont(g_onsyuri_module.FS, g_onsyuri_index.gamedir);`,
  );
  html = html.replace(/<\/head>/iu, `${TEXT_HOOK_TAG}\n</head>`);
  files.set(
    "text-hook.js",
    await readFile(new URL("./browser/text-hook.js", import.meta.url)),
  );
  files.set("index.html", html);
  files.set("onsyuri.js", js);
  return files;
}
