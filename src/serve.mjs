import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";

import { within } from "./files.mjs";
import { findWebExport } from "./web.mjs";

const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".gif", "image/gif"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".mp3", "audio/mpeg"],
  [".ogg", "audio/ogg"],
  [".oga", "audio/ogg"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".ttf", "font/ttf"],
  [".txt", "text/plain; charset=utf-8"],
  [".wav", "audio/wav"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".wasm", "application/wasm"],
]);

function rangeFrom(header, size) {
  if (!header) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim());
  if (!match || (!match[1] && !match[2]) || size === 0) return null;
  if (
    !match[1] &&
    (!Number.isSafeInteger(Number(match[2])) || Number(match[2]) <= 0)
  )
    return null;
  const start = match[1]
    ? Number(match[1])
    : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Number(match[2]) : size - 1;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start >= size ||
    end < start
  )
    return null;
  return { start, end: Math.min(end, size - 1) };
}

export async function serveWebExport({
  rootDir,
  port = 4184,
  host = "127.0.0.1",
}) {
  const { directory, metadata } = await findWebExport(rootDir);
  const combined = metadata.layout === "combined";
  const root = await realpath(combined ? dirname(directory) : directory);
  const web = combined ? join(root, "web") : root;
  const launchPath = combined ? "/web/" : "/";
  const numericPort = /^\d+$/u.test(String(port)) ? Number(port) : -1;
  if (
    !Number.isInteger(numericPort) ||
    numericPort < 0 ||
    numericPort > 65535
  ) {
    throw new Error(`Invalid port: ${port}`);
  }
  if (!(await stat(join(web, "index.html"))).isFile())
    throw new Error("Web export has no index.html.");
  const manifest = JSON.parse(
    await readFile(join(web, "onsyuri_index.json"), "utf8"),
  );
  const allowed = new Set();
  for (const { url } of manifest.files) {
    const asset = new URL(url, `http://local${launchPath}`);
    if (asset.origin !== "http://local") continue;
    allowed.add(decodeURIComponent(asset.pathname));
  }

  const server = createServer(async (request, response) => {
    response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    response.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Accept-Ranges", "bytes");
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    try {
      const address = new URL(request.url ?? "/", "http://local");
      if (combined && address.pathname === "/") {
        response.writeHead(302, { Location: launchPath }).end();
        return;
      }
      const path = decodeURIComponent(address.pathname);
      if (path.split("/").some((part) => part.startsWith("."))) {
        response.writeHead(404).end("Not found\\n");
        return;
      }
      const local = resolve(
        root,
        "." + path + (path.endsWith("/") ? "index.html" : ""),
      );
      const shared = allowed.has(path);
      const file =
        within(root, local) &&
        (within(web, local) || shared) &&
        (await realpath(local).catch(() => undefined));
      const info =
        file &&
        (shared ? within(root, file) : within(web, file)) &&
        (await stat(file).catch(() => undefined));
      if (!info || !info.isFile()) {
        response
          .writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
          .end("Not found\n");
        return;
      }
      const range = rangeFrom(request.headers.range, info.size);
      if (range === null) {
        response
          .writeHead(416, { "Content-Range": `bytes */${info.size}` })
          .end();
        return;
      }
      const start = range?.start ?? 0;
      const end = range?.end ?? info.size - 1;
      const headers = {
        "Cache-Control": "no-cache",
        "Content-Length": end - start + 1,
        "Content-Type":
          MIME_TYPES.get(extname(file).toLowerCase()) ??
          "application/octet-stream",
      };
      if (range)
        headers["Content-Range"] = `bytes ${start}-${end}/${info.size}`;
      response.writeHead(range ? 206 : 200, headers);
      if (request.method === "HEAD" || info.size === 0) response.end();
      else await pipeline(createReadStream(file, { start, end }), response);
    } catch {
      if (!response.headersSent)
        response.writeHead(400).end("Invalid request\n");
      else response.destroy();
    }
  });
  await new Promise((accept, reject) => {
    server.once("error", reject);
    server.listen(numericPort, host, accept);
  });
  return {
    server,
    root,
    url: `http://${host}:${server.address().port}${launchPath}`,
  };
}
