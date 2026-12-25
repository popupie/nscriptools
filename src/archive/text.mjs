import iconv from "iconv-lite";

export function decodeName(bytes) {
  return iconv.decode(bytes, "cp932");
}

export function encodeName(name) {
  const bytes = iconv.encode(name, "cp932");
  if (bytes.length > 255 || decodeName(bytes) !== name) {
    throw new Error(`Archive name must fit in 255 Shift JIS bytes: ${name}`);
  }
  return bytes;
}

export function safeArchiveName(name) {
  const path = name.replaceAll("\\", "/");
  const parts = path.split("/");
  if (
    parts.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        /[<>:"|?*\u0000-\u001f\u007f\ufffd]|[. ]$/u.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part),
    )
  ) {
    throw new Error(`Unsafe archive path: ${JSON.stringify(name)}`);
  }
  return path;
}
