import { lstat, mkdir, readdir, rename, rmdir } from "node:fs/promises";
import { join } from "node:path";

import { COMBINED_GAME_DIR } from "./constants.mjs";
import { noOutput } from "./files.mjs";
import { withSharedGameAssets } from "./web-assets.mjs";

export async function withCombinedGame(game, container, write) {
  const nativeRoot = join(container, COMBINED_GAME_DIR);
  const staged = join(container, ".nscriptools-layout");
  const stagedGame = join(staged, COMBINED_GAME_DIR);
  await mkdir(staged);

  const moving = game.root !== nativeRoot;
  const moved = [];
  let stagedGameExists = false;
  let installed = false;
  let committed = false;
  let keepStaging = false;
  try {
    if (moving) {
      await mkdir(stagedGame);
      stagedGameExists = true;
      // Move the native tree as a unit so all relative paths still work.
      for (const name of await readdir(container)) {
        if (name.startsWith(".") || name.toLowerCase() === "web") continue;
        await rename(join(container, name), join(stagedGame, name));
        moved.push(name);
      }
      await noOutput(nativeRoot);
      await rename(stagedGame, nativeRoot);
      installed = true;
    } else if (!(await lstat(nativeRoot)).isDirectory()) {
      throw new Error(`Expected a regular native game folder: ${nativeRoot}`);
    }

    const native = { ...game, root: nativeRoot };
    return await withSharedGameAssets(native, async () => {
      const result = await write(native);
      committed = true;
      return result;
    });
  } catch (error) {
    if (committed || !stagedGameExists) throw error;
    try {
      if (installed) await rename(nativeRoot, stagedGame);
      for (const name of moved.reverse()) {
        const original = join(container, name);
        await noOutput(original);
        await rename(join(stagedGame, name), original);
      }
      await rmdir(stagedGame);
    } catch (failure) {
      keepStaging = true;
      throw new AggregateError(
        [error, failure],
        `Could not restore the native game folder. Recovery files are in ${staged}.`,
      );
    }
    throw error;
  } finally {
    if (!keepStaging) await rmdir(staged);
  }
}
