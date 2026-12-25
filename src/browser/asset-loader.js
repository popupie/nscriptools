function nscriptoolsAssetPath(path) {
  return g_onsyuri_module.PATH.normalize(path);
}

function nscriptoolsMountGame(mountGame) {
  return (fs, root, files, urlBase, lazyLoad) => {
    const assets = files.map((file) => {
      if (!(file.lazyload ?? lazyLoad)) return file;
      return {
        ...file,
        path: nscriptoolsAssetPath(file.path).toLowerCase(),
        url: file.url || `${urlBase}${file.path.replace(/^\//u, "")}`,
      };
    });
    return new Proxy(mountGame(fs, root, assets, urlBase, lazyLoad), {
      get(filemap, key) {
        return Reflect.get(
          filemap,
          typeof key === "string" ? nscriptoolsAssetPath(key) : key,
        );
      },
    });
  };
}

async function nscriptoolsFetchAsset(fs, path, filemap) {
  path = nscriptoolsAssetPath(path);
  const file = filemap[path];
  if (!file || file.loaded || file.pending) return;
  file.pending = true;
  try {
    const response = await fetch(file.url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const parent = path.slice(0, path.lastIndexOf("/"));
    if (parent) fs.mkdirTree(parent);
    fs.writeFile(path, bytes);
  } catch (error) {
    console.error(`Could not load game file ${file.url}`, error);
  } finally {
    // Onscripter-Yuri waits for this flag before trying to open the file again.
    file.loaded = true;
  }
}
