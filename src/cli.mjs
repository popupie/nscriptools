import { createRequire } from "node:module";
import { parseArgs } from "node:util";

import { PACK_MODES } from "./constants.mjs";
import { formatInspection, inspectPath } from "./inspect.mjs";
import { migrateWebExport } from "./migrate.mjs";
import { packNscripter } from "./pack.mjs";
import { serveWebExport } from "./serve.mjs";
import { unpackNscripter } from "./unpack.mjs";
import { packageNscripterGame } from "./web.mjs";

const { version: TOOL_VERSION } = createRequire(import.meta.url)(
  "../package.json",
);

const GLOBAL_OPTIONS = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
};

const COMMAND_OPTIONS = new Map([
  ["inspect", {}],
  [
    "web",
    {
      separate: { type: "string", short: "s" },
      font: { type: "string", short: "f" },
      migrate: { type: "boolean", short: "m" },
    },
  ],
  ["serve", {}],
  ["unpack", {}],
  ["pack", {}],
  ["modes", {}],
  ["help", {}],
]);

export function helpText() {
  return `nscriptools

A command line tool for NScripter games. It checks game files, unpacks
supported archives, packs folders into archives, and creates a website with
Onscripter-Yuri.

Commands
  inspect   Show the script, executables, and archive details it can detect.
  web       Create a website, or update an existing export in place.
  serve     Start a local server for testing and playing an export.
  unpack    Extract archive files into a new folder.
  pack      Pack a folder into an archive.
  modes     List the supported pack modes.
  help      Show this help.

Usage
  nscriptools inspect <input>
  nscriptools web <input> [output folder] [runtime] [--separate <true|false>] [--font <file>]
  nscriptools web <input> --migrate
  nscriptools serve <input> [port]
  nscriptools unpack <input> [output folder]
  nscriptools pack <input> [mode] [output]
  nscriptools modes
  nscriptools help
  nscriptools --version

Options
  -h, --help                      Show this help.
  -v, --version                   Show the nscriptools version.
  -s, --separate <true|false>     Create a separate web export (default: true).
                                   false extracts and removes archives in place.
                                  Use false to add web/ to the game and share the files.
  -f, --font <file>               Use a local Japanese font for the website.
  -m, --migrate                   Update an existing web export in place.

The runtime can be a 7z, ZIP, or extracted Onscripter-Yuri folder.
Pack uses NSA by default. The default server port is 4184.

Examples
  nscriptools web "/path/to/Game" "./output/Web Game"
  nscriptools web "/path/to/Game" --separate=false
  nscriptools web "/path/to/Game/web" --migrate
  nscriptools serve "/path/to/Game"

Use these commands only with games you own or have permission to work with.`;
}

function usageError(message) {
  return new Error(`${message}\n\n${helpText()}`);
}

function requireCount(command, positionals, minimum, maximum = minimum) {
  const valid =
    positionals.length >= minimum &&
    positionals.length <= maximum &&
    !positionals.includes("");
  if (valid) return;
  const expected =
    minimum === maximum
      ? minimum === 1
        ? "an input path"
        : "no positional arguments"
      : `${minimum} to ${maximum} values`;
  throw usageError(`${command} expects ${expected}.`);
}

function parseCommandArgs(args, commandOptions) {
  const { values, positionals, tokens } = parseArgs({
    args,
    options: { ...GLOBAL_OPTIONS, ...commandOptions },
    allowPositionals: true,
    tokens: true,
  });
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    const { name, rawName, inlineValue, value } = token;
    if (seen.has(name))
      throw usageError(`--${name} may only be specified once.`);
    seen.add(name);
    if (inlineValue && rawName.length === 2 && value.startsWith("="))
      values[name] = value.slice(1);
    if (
      ["separate", "font"].includes(name) &&
      values[name] !== undefined &&
      values[name] === ""
    )
      throw usageError(`--${name} requires a value.`);
  }
  return { options: values, positionals };
}

function webOptions(options) {
  if (
    options.migrate &&
    (options.separate !== undefined || options.font !== undefined)
  )
    throw usageError("Migration uses the existing layout and font.");
  if (
    options.separate !== undefined &&
    options.separate !== "true" &&
    options.separate !== "false"
  )
    throw usageError("--separate must be true or false.");
  return {
    separate:
      options.separate === undefined ? true : options.separate === "true",
    fontPath: options.font,
    migrate: options.migrate === true,
  };
}

export async function runCli(argv) {
  const [first = "help", ...rest] = argv;
  const global = first.startsWith("-");
  const command = global ? "help" : first;
  const commandOptions = COMMAND_OPTIONS.get(command);
  if (!commandOptions) throw usageError(`Unknown command: ${command}`);

  const { options, positionals } = parseCommandArgs(
    global ? argv : rest,
    commandOptions,
  );
  if (options.version) return TOOL_VERSION;
  if (options.help) return helpText();
  if (command === "help") {
    requireCount(command, positionals, 0);
    return helpText();
  }
  if (command === "modes") {
    requireCount(command, positionals, 0);
    return PACK_MODES.map((mode) => `${mode.name}  ${mode.label}`).join("\n");
  }

  const [input, second, third] = positionals;

  if (command === "inspect") {
    requireCount(command, positionals, 1);
    return formatInspection(await inspectPath(input));
  }
  if (command === "web") {
    const parsed = webOptions(options);
    requireCount(command, positionals, 1, parsed.migrate ? 1 : 3);
    if (parsed.migrate) {
      const result = await migrateWebExport({
        exportDir: input,
      });
      return result.migrated
        ? `Updated web export to ${result.version}.\nOutput: ${result.outputDir}`
        : `Web export is already at version ${result.version}.\nOutput: ${result.outputDir}`;
    }
    const result = await packageNscripterGame({
      sourcePath: input,
      outputDir: second,
      runtimePath: third,
      separate: parsed.separate,
      fontPath: parsed.fontPath,
    });
    return `Created web export for ${result.title}.\nOutput: ${result.outputDir}`;
  }
  if (command === "serve") {
    requireCount(command, positionals, 1, 2);
    const result = await serveWebExport({ rootDir: input, port: second });
    return `Serving ${result.root}\nOpen: ${result.url}`;
  }
  if (command === "unpack") {
    requireCount(command, positionals, 1, 2);
    const result = await unpackNscripter({
      sourcePath: input,
      outputDir: second,
    });
    return `Unpacked ${result.files} files.\nOutput: ${result.outputDir}`;
  }
  if (command === "pack") {
    requireCount(command, positionals, 1, 3);
    const result = await packNscripter({
      sourcePath: input,
      modeName: second,
      outputDir: third,
    });
    return `Created ${result.mode.label} archive.\nOutput: ${result.outputDir}`;
  }
}
