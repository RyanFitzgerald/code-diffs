import { invoke } from "@tauri-apps/api/core";

export interface RepoInfo {
  root: string;
  name: string;
  branch: string;
}

export interface FileChange {
  path: string;
  old_path: string | null;
  status: string; // M, A, D, R, C, T, U (untracked)
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface Changes {
  branch: string;
  files: FileChange[];
}

export function resolveRepo(path: string): Promise<RepoInfo> {
  return invoke("resolve_repo", { path });
}

export function getChanges(root: string): Promise<Changes> {
  return invoke("get_changes", { root });
}

export function getDiff(root: string, file: FileChange): Promise<string> {
  return invoke("get_diff", {
    root,
    path: file.path,
    oldPath: file.old_path,
    status: file.status,
  });
}

export function getFileLines(root: string, path: string): Promise<string[]> {
  return invoke("get_file_lines", { root, path });
}

export function startupPaths(): Promise<string[]> {
  return invoke("startup_paths");
}
