{
  const recent = [];
  const cached = new Map();
  const surfaces = new Map();
  const visible = new Map();
  let glyphInfo;
  let savedText;
  let accumulationSurface;
  let history = false;
  let systemMenu = false;
  let needsPublish = true;
  let frame = 0;
  let overlay;
  let panel;
  let transcript;
  let transcriptTimer;
  let lastRecord = "";
  let label = "";
  let currentHeap;
  let heapWords;
  let stdoutLine = "";

  // Offsets from the official wasm32 build. See the matching draw and
  // compositing hooks in runtime-text.mjs.
  const surfaceOffset = 9364;
  const systemMenuOffset = 9460;
  const textCacheOffset = 9932;
  const fontFamily =
    '"NScriptools game font", "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';

  function readRect(words, pointer) {
    const index = pointer >>> 2;
    return {
      x: words[index],
      y: words[index + 1],
      width: words[index + 2],
      height: words[index + 3],
    };
  }

  function containsCenter(rect, glyph) {
    const x = glyph.x + glyph.width / 2;
    const y = glyph.y + glyph.height / 2;
    return (
      x >= rect.x &&
      y >= rect.y &&
      x < rect.x + rect.width &&
      y < rect.y + rect.height
    );
  }

  function put(target, glyph) {
    target.set(`${glyph.x},${glyph.y}`, glyph);
  }

  function paintGlyph(surface, glyph) {
    if (surface === accumulationSurface) {
      put(visible, glyph);
      needsPublish = true;
    } else {
      if (!surfaces.has(surface)) surfaces.set(surface, new Map());
      put(surfaces.get(surface), glyph);
    }
  }

  function surfaceText(surface) {
    return surface === accumulationSurface ? visible : surfaces.get(surface);
  }

  function clearRegion(surface, clip) {
    const glyphs = surfaceText(surface);
    if (!glyphs) return;
    for (const [key, glyph] of glyphs) {
      if (!containsCenter(clip, glyph)) continue;
      glyphs.delete(key);
      if (surface === accumulationSurface) needsPublish = true;
    }
  }

  function copyGlyphs(glyphs, surface, src, dst) {
    for (const glyph of glyphs) {
      if (!containsCenter(src, glyph)) continue;
      paintGlyph(surface, {
        ...glyph,
        x: dst.x + glyph.x - src.x,
        y: dst.y + glyph.y - src.y,
      });
    }
  }

  function readGlyphInfo(code, font, cache, heap, words) {
    glyphInfo = {
      text: String.fromCharCode(code),
      cache,
      vertical: words[(font + 92) >>> 2] === 1,
      fontSize: Math.min(words[(font + 20) >>> 2], words[(font + 24) >>> 2]),
      bold: heap[font + 72] !== 0,
    };
  }

  function drawGlyph(rect, surface, engine, words) {
    if (!glyphInfo || !rect.width || !rect.height) return;
    accumulationSurface = words[(engine + surfaceOffset) >>> 2];
    const { cache, ...font } = glyphInfo;
    const ratio = words[(engine + 864) >>> 2] / words[(engine + 868) >>> 2];
    const glyph = {
      ...rect,
      ...font,
      fontSize: Math.max(1, Math.trunc(font.fontSize * ratio)),
    };
    if (cache) {
      if (!cached.has(cache)) cached.set(cache, new Map());
      put(cached.get(cache), glyph);
    }
    if (surface) paintGlyph(surface, glyph);
  }

  function redraw(engine, surface, clip, words) {
    accumulationSurface = words[(engine + surfaceOffset) >>> 2];
    clearRegion(surface, clip);
  }

  function composite(cache, surface, clip, words) {
    const glyphs =
      cached.get(cache) ?? surfaces.get(words[(cache + 128) >>> 2]);
    if (!glyphs?.size) return;
    // SDL supplies the clipped source and destination rectangles. Cached
    // choice labels can have different color cells tiled across the surface.
    const src = readRect(words, clip);
    const dst = readRect(words, clip + 16);
    const cellX = words[(cache + 76) >>> 2] * words[(cache + 48) >>> 2];
    src.x += cellX;
    src.width = dst.width;
    src.height = dst.height;
    copyGlyphs(glyphs.values(), surface, src, dst);
  }

  function blit(source, destination, clip, words) {
    const glyphs = surfaceText(source);
    if (!glyphs?.size && !surfaceText(destination)?.size) return;
    const dst = readRect(words, clip);
    const src = readRect(words, clip + 16);
    const text =
      source === destination ? [...glyphs.values()] : glyphs?.values();
    clearRegion(destination, dst);
    if (text) copyGlyphs(text, destination, src, dst);
  }

  function sortGlyphs(a, b) {
    if (a.vertical && b.vertical) return b.x - a.x || a.y - b.y;
    return a.y - b.y || a.x - b.x;
  }

  function textRuns() {
    const runs = [];
    for (const glyph of [...visible.values()].sort(sortGlyphs)) {
      const previous = runs.at(-1);
      const gap = glyph.vertical
        ? glyph.y - (previous?.y + previous?.height)
        : glyph.x - (previous?.x + previous?.width);
      const sameLine = glyph.vertical
        ? glyph.x === previous?.x
        : glyph.y === previous?.y;
      if (
        sameLine &&
        previous.vertical === glyph.vertical &&
        previous.bold === glyph.bold &&
        previous.fontSize === glyph.fontSize &&
        gap <= glyph.fontSize * 0.8 &&
        gap >= -glyph.fontSize * 0.5
      ) {
        previous.text += glyph.text;
        previous.width = Math.max(
          previous.width,
          glyph.x + glyph.width - previous.x,
        );
        previous.height = Math.max(
          previous.height,
          glyph.y + glyph.height - previous.y,
        );
      } else {
        runs.push({ ...glyph });
      }
    }
    return runs.filter(({ text }) => text.trim());
  }

  function updateTranscript(text) {
    clearTimeout(transcriptTimer);
    if (!text || text === lastRecord) return;
    const currentLabel = label;
    transcriptTimer = setTimeout(() => {
      const record = Object.freeze({ text, label: currentLabel });
      lastRecord = text;
      recent.push(record);
      if (recent.length > 2000) recent.shift();
      if (panel && !panel.hidden) showTranscript();
      window.dispatchEvent(
        new CustomEvent("nscriptertext", { detail: record }),
      );
    }, 220);
  }

  function showTranscript() {
    transcript.value = recent.map((entry) => entry.text).join("\n");
    transcript.scrollTop = transcript.scrollHeight;
  }

  function publishOverlay() {
    frame = 0;
    if (!overlay) return;
    const canvas = document.getElementById("canvas");
    const canvasRect = canvas?.getBoundingClientRect();
    const scaleX = canvasRect?.width / globalThis.g_screen_width;
    const scaleY = canvasRect?.height / globalThis.g_screen_height;
    const entries =
      scaleX > 0 && scaleY > 0
        ? textRuns().map((run) => ({
            text: run.text,
            nativeLine: true,
            rect: {
              left: canvasRect.left + run.x * scaleX,
              top: canvasRect.top + run.y * scaleY,
              width: run.width * scaleX,
              height: run.height * scaleY,
            },
            style: {
              fontFamily,
              fontSize: `${run.fontSize * scaleY}px`,
              lineHeight: `${run.vertical ? run.width * scaleX : run.height * scaleY}px`,
              fontWeight: run.bold ? "700" : "400",
              writingMode: run.vertical ? "vertical-rl" : "horizontal-tb",
              textAlign: "left",
              whiteSpace: "pre",
              overflowWrap: "normal",
            },
          }))
        : [];
    const layout = JSON.stringify(entries);
    const text = entries.map((entry) => entry.text).join("\n");
    if (overlay.dataset.nscriptoolsEntries !== layout)
      overlay.dataset.nscriptoolsEntries = layout;
    if (overlay.dataset.nscriptoolsHistory !== String(history))
      overlay.dataset.nscriptoolsHistory = String(history);
    if (overlay.textContent !== text) {
      overlay.textContent = text;
      if (!systemMenu && !history) updateTranscript(text);
    }
  }

  function requestPublish() {
    if (!frame) frame = requestAnimationFrame(publishOverlay);
  }

  function present(engine, words) {
    const mode = words[(engine + systemMenuOffset) >>> 2];
    const nativeMenu = Boolean(mode) && Boolean(savedText);
    if (needsPublish || nativeMenu !== systemMenu) {
      needsPublish = false;
      history =
        (mode === 5 && nativeMenu) ||
        [...visible.values()].some((glyph) => glyph.history);
      systemMenu = nativeMenu;
      requestPublish();
    }
  }

  globalThis.nscriptoolsTextDraw = (event, a, b, c, heap) => {
    if (heap !== currentHeap) {
      currentHeap = heap;
      heapWords = new Int32Array(heap.buffer);
    }
    const words = heapWords;
    switch (event) {
      case -1:
        readGlyphInfo(a, b, c, heap, words);
        break;
      case -2:
        drawGlyph(readRect(words, a), b, c, words);
        break;
      case -3:
        redraw(a, b, readRect(words, c), words);
        break;
      case -4:
        composite(a, b, c, words);
        break;
      case -5:
        cached.delete(a);
        break;
      case -6:
        present(a, words);
        break;
      case -7:
        savedText = new Map(cached.get(a + textCacheOffset));
        break;
      case -8:
        if (savedText) cached.set(a + textCacheOffset, savedText);
        savedText = undefined;
        break;
      case -9:
        for (const glyph of cached.get(a)?.values() ?? []) glyph.history = true;
        break;
      case -10:
        surfaces.delete(a);
        break;
      case -11:
        blit(a, b, c, words);
        break;
    }
  };

  // The runtime's trace is used for the transcript label only.
  globalThis.nscriptoolsTextBytes = (iov, count, heap, words) => {
    for (let index = 0; index < count; index += 1) {
      const pointer = words[(iov >>> 2) + index * 2];
      const length = words[(iov >>> 2) + index * 2 + 1];
      for (const byte of heap.subarray(pointer, pointer + length)) {
        if (byte === 10) {
          const location = /^\*{5} +executeLabel ([^:]+):\d+\//u.exec(
            stdoutLine,
          );
          if (location) label = location[1];
          stdoutLine = "";
        } else if (stdoutLine.length < 256)
          stdoutLine += String.fromCharCode(byte);
      }
    }
  };

  window.nscriptoolsText = () => recent.slice();
  window.nscriptertoolsText = window.nscriptoolsText;
  globalThis.nscriptoolsLoadTextFont = async (fs, directory) => {
    if (typeof FontFace !== "function") return;
    try {
      const face = new FontFace(
        "NScriptools game font",
        fs.readFile(directory + "/default.ttf"),
      );
      document.fonts.add(await face.load());
    } catch {
      // The browser can fall back to its own font if it cannot load the font
      // used by SDL, for example when a file uses a format only FreeType reads.
    }
  };

  function createOverlay() {
    overlay = document.createElement("div");
    overlay.id = "nscriptools-text";
    overlay.setAttribute("aria-hidden", "true");
    overlay.style.cssText =
      "position:fixed;left:0;top:0;opacity:0;pointer-events:none;user-select:none";
    document.body.appendChild(overlay);
    window.addEventListener("resize", requestPublish);
    window.addEventListener("scroll", requestPublish, true);
    const canvas = document.getElementById("canvas");
    if (canvas && typeof ResizeObserver === "function") {
      new ResizeObserver(requestPublish).observe(canvas);
    }
    requestPublish();
  }

  function transcriptUiEnabled() {
    if (globalThis.nscriptoolsTranscriptUi === false) return false;
    if (
      typeof document !== "undefined" &&
      document.documentElement?.dataset?.nscriptoolsTranscriptUi === "off"
    )
      return false;
    return globalThis.nscriptoolsTextHost !== true;
  }

  function start() {
    createOverlay();
    if (!transcriptUiEnabled()) return;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Transcript";
    button.style.cssText = "position:fixed;bottom:12px;right:12px;z-index:20";
    button.setAttribute("aria-expanded", "false");

    panel = document.createElement("div");
    panel.hidden = true;
    panel.style.cssText =
      "position:fixed;right:12px;bottom:46px;width:min(32rem,calc(100vw - 24px));z-index:20";
    transcript = document.createElement("textarea");
    transcript.readOnly = true;
    transcript.setAttribute("aria-label", "Game transcript");
    transcript.style.cssText =
      "display:block;box-sizing:border-box;width:100%;height:min(40vh,18rem);padding:12px";
    transcript.addEventListener("keydown", (event) => event.stopPropagation());

    button.addEventListener("click", () => {
      panel.hidden = !panel.hidden;
      button.setAttribute("aria-expanded", String(!panel.hidden));
      if (!panel.hidden) {
        showTranscript();
        transcript.focus();
      }
    });
    panel.append(transcript);
    document.body.append(panel, button);
  }

  // The hook is injected into <head> before <body> exists, so wait for the
  // DOM; if the script ever runs after the DOM is ready, start immediately.
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
}
