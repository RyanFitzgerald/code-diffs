import type { FileChange } from "./api";

export interface TreeDir {
  kind: "dir";
  name: string;
  path: string;
  dirs: TreeDir[];
  files: TreeFile[];
}

export interface TreeFile {
  kind: "file";
  name: string;
  file: FileChange;
}

export function buildTree(files: FileChange[]): TreeDir {
  const root: TreeDir = { kind: "dir", name: "", path: "", dirs: [], files: [] };
  for (const f of files) {
    const parts = f.path.split("/");
    let dir = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const name = parts[i];
      let next = dir.dirs.find((d) => d.name === name);
      if (!next) {
        next = {
          kind: "dir",
          name,
          path: dir.path ? `${dir.path}/${name}` : name,
          dirs: [],
          files: [],
        };
        dir.dirs.push(next);
      }
      dir = next;
    }
    dir.files.push({ kind: "file", name: parts[parts.length - 1], file: f });
  }
  compress(root);
  sort(root);
  return root;
}

/** Collapse single-child directory chains: a/b/c shown as one entry. */
function compress(dir: TreeDir): void {
  for (const child of dir.dirs) compress(child);
  dir.dirs = dir.dirs.map((child) => {
    while (child.files.length === 0 && child.dirs.length === 1) {
      const only = child.dirs[0];
      child = { ...only, name: `${child.name}/${only.name}` };
    }
    return child;
  });
}

function sort(dir: TreeDir): void {
  dir.dirs.sort((a, b) => a.name.localeCompare(b.name));
  dir.files.sort((a, b) => a.name.localeCompare(b.name));
  for (const child of dir.dirs) sort(child);
}
