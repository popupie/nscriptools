export const PACK_MODES = [
  { name: "nsa", label: "NSA", archive: "arc.nsa" },
  { name: "sar", label: "SAR", archive: "arc.sar" },
  { name: "ns2", label: "NS2", archive: "00.ns2" },
];

export const ARCHIVE_EXTENSIONS = new Set([".nsa", ".sar", ".ns2", ".___"]);
export const COMBINED_GAME_DIR = "arc";
export const COMBINED_ASSET_BASE = `../${COMBINED_GAME_DIR}/`;
export const WEB_SCRIPT_NAMES = ["0.txt", "00.txt", "nscript.dat"];
export const SCRIPT_NAMES = [
  "0.txt",
  "00.txt",
  "nscr_sec.dat",
  "nscript.___",
  "nscript.dat",
  "onscript.nt2",
  "onscript.nt3",
  "0.utf",
  "00.utf",
];
export const WEB_EXPORT_VERSION = "2026.12.25";
