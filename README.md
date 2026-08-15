# Code Diffs

A small, fast, cross-platform desktop viewer for uncommitted git changes.
Built with Tauri 2 (Rust + system webview), so the binary is small and
memory usage stays low.

![screenshot](docs/screenshot.png)

## Features

- GitHub-style diffs: red/green line backgrounds, word-level change
  emphasis, side-by-side (split) and unified layouts.
- Syntax highlighting via Shiki with the GitHub light/dark themes.
- Light, dark, and follow-system themes.
- File tree of the working-tree changes with per-file status
  (modified / added / deleted / renamed), filterable.
- One tab per repository; open as many repos as you want.
- Scroll through all files like a GitHub review; collapse files;
  click a hunk's `⇡` (or the trailing `⇣`) to reveal unchanged context
  lines, 20 at a time.
- Refreshes automatically when the window regains focus; manual `↻`
  button too.

## What it shows

The working tree compared against `HEAD` (staged + unstaged), plus
untracked files as additions. Binary files and pure renames are labeled
rather than diffed.

## Development

Requirements: Rust (see `mise.toml`), Node 20+, git.

```sh
npm install
npx tauri dev            # run the app
npx tauri dev -- -- ~/some/repo   # open a specific repo
```

## Build

```sh
npx tauri build
```

The bundle lands in `src-tauri/target/release/bundle/`. To open a repo
from the terminal, point the binary at it:

```sh
alias diffs='"/Applications/Code Diffs.app/Contents/MacOS/code-diffs"'
diffs .          # open the current repo
diffs ~/a ~/b    # open two repos in tabs
```

With no argument the app opens the repository containing the current
working directory. Repos stay open across launches.
