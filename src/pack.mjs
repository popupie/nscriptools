import { basename, extname, join, resolve } from "node:path";

import { writeArchive } from "./archive/archive.mjs";
import { PACK_MODES, SCRIPT_NAMES } from "./constants.mjs";
import {
  copyPath,
  isArchivePath,
  listFiles,
  newOutput,
  noOutput,
  webPath,
  within,
} from "./files.mjs";
import { findGame } from "./inspect.mjs";

function supportFile(name) {
  return (
    !name.includes("/") &&
    (SCRIPT_NAMES.includes(name.toLowerCase()) ||
      /^\d{1,4}\.txt$/iu.test(name) ||
      /^(?:default\.ttf|envdata|kidoku\.dat|gloval\.sav|global\.sav|save\d+\.dat)$/iu.test(
        name,
      ) ||
      /\.(?:exe|dll|ico|ini|txt)$/iu.test(name))
  );
}

export async function packNscripter({ sourcePath, modeName, outputDir }) {
  const game = await findGame(sourcePath);
  const source = game.root;
  const mode = PACK_MODES.find(
    ({ name }) => name === (modeName ?? "nsa").toLowerCase(),
  );
  if (!mode)
    throw new Error(`Unknown pack mode: ${modeName}. Choose nsa, sar, or ns2.`);
  const files = (
    await listFiles(source, {
      skip: (name, path) =>
        path === join(source, "web") || name === ".git" || name === ".DS_Store",
    })
  ).map((path) => ({ path, name: webPath(source, path) }));
  if (!game.script) {
    if (extname(resolve(sourcePath)).toLowerCase() === ".exe")
      throw new Error("No NScripter script was found.");
    const output = resolve(outputDir ?? `${source}.${mode.name}`);
    if (extname(output).toLowerCase() !== `.${mode.name}`) {
      throw new Error(`Use the .${mode.name} extension for the archive.`);
    }
    await noOutput(output);
    await writeArchive(output, mode.name, files);
    return { archives: 1, mode, outputDir: output };
  }
  if (files.some(({ name }) => isArchivePath(name)))
    throw new Error("Unpack the game archives before packing the game.");
  if (mode.name !== "nsa") {
    throw new Error(
      "Pack a game folder in NSA mode. Use a plain asset folder for SAR or NS2.",
    );
  }
  const output = resolve(outputDir ?? `${source} packed`);
  if (within(source, output))
    throw new Error("Choose an output folder outside the game folder.");
  const assets = files.filter(({ name }) => !supportFile(name));
  if (assets.length === 0) throw new Error("No game assets were found.");
  return newOutput(output, async (destination) => {
    for (const file of files.filter(({ name }) => supportFile(name))) {
      await copyPath(file.path, join(destination, file.name));
    }
    await writeArchive(join(destination, mode.archive), mode.name, assets);
    return { archives: 1, mode, outputDir: destination };
  });
}
