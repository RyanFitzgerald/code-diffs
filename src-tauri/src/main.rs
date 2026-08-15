// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::path::Path;
use std::process::Command;
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::Emitter;

/// SHA of git's well-known empty tree, used as a diff base when HEAD does not exist yet.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

#[derive(Serialize)]
struct RepoInfo {
    root: String,
    name: String,
    branch: String,
}

#[derive(Serialize)]
struct FileChange {
    path: String,
    old_path: Option<String>,
    status: String,
    additions: i64,
    deletions: i64,
    binary: bool,
}

#[derive(Serialize)]
struct Changes {
    branch: String,
    files: Vec<FileChange>,
}

fn git(root: &str, args: &[&str]) -> Result<Vec<u8>, String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(root)
        .args(args)
        .output()
        .map_err(|e| format!("failed to run git: {e}"))?;
    // `git diff --no-index` exits 1 when files differ; treat any run that
    // produced stdout as a success and only surface stderr otherwise.
    if !out.status.success() && out.stdout.is_empty() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(out.stdout)
}

fn git_str(root: &str, args: &[&str]) -> Result<String, String> {
    git(root, args).map(|b| String::from_utf8_lossy(&b).to_string())
}

fn branch_name(root: &str) -> String {
    if let Ok(s) = git_str(root, &["symbolic-ref", "--short", "-q", "HEAD"]) {
        let s = s.trim();
        if !s.is_empty() {
            return s.to_string();
        }
    }
    if let Ok(s) = git_str(root, &["rev-parse", "--short", "HEAD"]) {
        let s = s.trim();
        if !s.is_empty() {
            return format!("detached @ {s}");
        }
    }
    "(no commits)".to_string()
}

fn head_or_empty_tree(root: &str) -> &'static str {
    match git_str(root, &["rev-parse", "--verify", "-q", "HEAD"]) {
        Ok(s) if !s.trim().is_empty() => "HEAD",
        _ => EMPTY_TREE,
    }
}

#[tauri::command]
fn resolve_repo(path: String) -> Result<RepoInfo, String> {
    let root = git_str(&path, &["rev-parse", "--show-toplevel"])?
        .trim()
        .to_string();
    if root.is_empty() {
        return Err(format!("{path} is not inside a git repository"));
    }
    let name = Path::new(&root)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| root.clone());
    Ok(RepoInfo {
        branch: branch_name(&root),
        root,
        name,
    })
}

/// Parse `git diff --numstat -z` output. Entries are either
/// `ADD\tDEL\tPATH\0` or, for renames, `ADD\tDEL\t\0OLD\0NEW\0`.
fn parse_numstat(bytes: &[u8]) -> Vec<(String, Option<String>, i64, i64, bool)> {
    let mut fields = bytes.split(|b| *b == 0);
    let mut out = Vec::new();
    while let Some(field) = fields.next() {
        if field.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(field);
        let mut parts = text.splitn(3, '\t');
        let (Some(a), Some(d), Some(rest)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let binary = a == "-";
        let additions = a.parse::<i64>().unwrap_or(0);
        let deletions = d.parse::<i64>().unwrap_or(0);
        if rest.is_empty() {
            // Rename: the next two NUL-separated fields are old and new path.
            let old = fields
                .next()
                .map(|f| String::from_utf8_lossy(f).to_string())
                .unwrap_or_default();
            let new = fields
                .next()
                .map(|f| String::from_utf8_lossy(f).to_string())
                .unwrap_or_default();
            out.push((new, Some(old), additions, deletions, binary));
        } else {
            out.push((rest.to_string(), None, additions, deletions, binary));
        }
    }
    out
}

/// Parse `git diff --name-status -z` output into (path, status) pairs.
fn parse_name_status(bytes: &[u8]) -> Vec<(String, String)> {
    let mut fields = bytes.split(|b| *b == 0);
    let mut out = Vec::new();
    while let Some(field) = fields.next() {
        if field.is_empty() {
            continue;
        }
        let status = String::from_utf8_lossy(field).to_string();
        let Some(p1) = fields.next() else { break };
        let p1 = String::from_utf8_lossy(p1).to_string();
        if status.starts_with('R') || status.starts_with('C') {
            let Some(p2) = fields.next() else { break };
            out.push((String::from_utf8_lossy(p2).to_string(), status));
        } else {
            out.push((p1, status));
        }
    }
    out
}

fn count_lines(root: &str, rel: &str) -> (i64, bool) {
    let full = Path::new(root).join(rel);
    match std::fs::read(&full) {
        Ok(bytes) => {
            if bytes.iter().take(8000).any(|b| *b == 0) {
                return (0, true);
            }
            let mut lines = bytes.iter().filter(|b| **b == b'\n').count() as i64;
            if !bytes.is_empty() && bytes.last() != Some(&b'\n') {
                lines += 1;
            }
            (lines, false)
        }
        Err(_) => (0, false),
    }
}

#[tauri::command]
fn get_changes(root: String) -> Result<Changes, String> {
    let base = head_or_empty_tree(&root);
    let numstat = git(&root, &["diff", base, "--numstat", "-M", "-z"])?;
    let name_status = git(&root, &["diff", base, "--name-status", "-M", "-z"])?;
    let untracked = git(&root, &["ls-files", "--others", "--exclude-standard", "-z"])?;

    let statuses: std::collections::HashMap<String, String> =
        parse_name_status(&name_status).into_iter().collect();

    let mut files: Vec<FileChange> = parse_numstat(&numstat)
        .into_iter()
        .map(|(path, old_path, additions, deletions, binary)| {
            let status = statuses
                .get(&path)
                .map(|s| s.chars().next().unwrap_or('M').to_string())
                .unwrap_or_else(|| "M".to_string());
            FileChange {
                path,
                old_path,
                status,
                additions,
                deletions,
                binary,
            }
        })
        .collect();

    for field in untracked.split(|b| *b == 0) {
        if field.is_empty() {
            continue;
        }
        let path = String::from_utf8_lossy(field).to_string();
        let (additions, binary) = count_lines(&root, &path);
        files.push(FileChange {
            path,
            old_path: None,
            status: "U".to_string(),
            additions,
            deletions: 0,
            binary,
        });
    }

    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(Changes {
        branch: branch_name(&root),
        files,
    })
}

#[tauri::command]
fn get_diff(root: String, path: String, old_path: Option<String>, status: String) -> Result<String, String> {
    if status == "U" {
        // Untracked file: diff against /dev/null so it renders as all additions.
        return git_str(
            &root,
            &["diff", "--no-color", "--no-index", "-U3", "--", "/dev/null", &path],
        );
    }
    let base = head_or_empty_tree(&root);
    let mut args: Vec<&str> = vec!["diff", base, "--no-color", "-U3", "-M", "--"];
    if let Some(old) = old_path.as_deref() {
        args.push(old);
    }
    args.push(&path);
    git_str(&root, &args)
}

/// Full current content of a changed file, used to expand unchanged context
/// around diff hunks. Errors on binary or oversized files; callers then
/// simply get no expansion UI.
#[tauri::command]
fn get_file_lines(root: String, path: String) -> Result<Vec<String>, String> {
    let full = Path::new(&root).join(&path);
    let bytes = std::fs::read(&full).map_err(|e| format!("cannot read {path}: {e}"))?;
    if bytes.len() > 5_000_000 {
        return Err("file too large for context expansion".to_string());
    }
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return Err("binary file".to_string());
    }
    let text = String::from_utf8_lossy(&bytes);
    let mut lines: Vec<String> = text.split('\n').map(|s| s.to_string()).collect();
    if lines.last().map(|l| l.is_empty()).unwrap_or(false) {
        lines.pop(); // trailing newline produces one phantom empty line
    }
    Ok(lines)
}

/// Repo candidates from CLI args, falling back to the process working directory.
#[tauri::command]
fn startup_paths() -> Vec<String> {
    let mut paths: Vec<String> = std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-') && Path::new(a).is_dir())
        .collect();
    if paths.is_empty() {
        if let Ok(cwd) = std::env::current_dir() {
            paths.push(cwd.to_string_lossy().to_string());
        }
    }
    paths
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let open = MenuItemBuilder::with_id("open-repo", "Open Repository…")
                .accelerator("CmdOrCtrl+O")
                .build(app)?;
            // On macOS the first submenu is the application menu.
            let app_menu = SubmenuBuilder::new(app, "Code Diffs")
                .about(None)
                .separator()
                .hide()
                .hide_others()
                .show_all()
                .separator()
                .quit()
                .build()?;
            let file_menu = SubmenuBuilder::new(app, "File")
                .item(&open)
                .separator()
                .close_window()
                .build()?;
            let edit_menu = SubmenuBuilder::new(app, "Edit")
                .undo()
                .redo()
                .separator()
                .cut()
                .copy()
                .paste()
                .select_all()
                .build()?;
            let window_menu = SubmenuBuilder::new(app, "Window")
                .minimize()
                .fullscreen()
                .build()?;
            let menu = MenuBuilder::new(app)
                .items(&[&app_menu, &file_menu, &edit_menu, &window_menu])
                .build()?;
            app.set_menu(menu)?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            if event.id() == "open-repo" {
                let _ = app.emit("menu-open-repo", ());
            }
        })
        .invoke_handler(tauri::generate_handler![
            resolve_repo,
            get_changes,
            get_diff,
            get_file_lines,
            startup_paths
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
