import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type { ThemedToken } from "shiki";
import * as api from "./api";
import type { FileChange } from "./api";
import { parseUnifiedDiff, buildRows, type FileRows } from "./diff";
import { langForPath, tokenizeLines } from "./highlight";
import { renderFileBody, type ViewMode } from "./render";
import { buildTree, type TreeDir } from "./tree";
import "./styles.css";

type Theme = "auto" | "light" | "dark";

interface FileUi {
  collapsed: boolean;
  rendered: boolean;
  rows: FileRows | null;
  leftToks: ThemedToken[][] | null;
  rightToks: ThemedToken[][] | null;
  binary: boolean;
}

interface Tab {
  root: string;
  name: string;
  branch: string;
  files: FileChange[];
  filesJson: string;
  error: string | null;
  filter: string;
  fileUi: Map<string, FileUi>;
}

const LARGE_DIFF = 2000; // changed lines; larger files start collapsed

const state = {
  tabs: [] as Tab[],
  active: 0,
  view: (localStorage.getItem("view") as ViewMode) || "split",
  theme: (localStorage.getItem("theme") as Theme) || "auto",
};

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel) as T;

const el = {
  tabs: () => $("#tabs"),
  branch: () => $("#branch"),
  tree: () => $("#tree"),
  diffs: () => $("#diffs"),
  filter: () => $<HTMLInputElement>("#filter"),
  viewToggle: () => $("#view-toggle"),
  themeToggle: () => $("#theme-toggle"),
};

// ---------------------------------------------------------------- theme

const media = window.matchMedia("(prefers-color-scheme: dark)");

function applyTheme(): void {
  const resolved = state.theme === "auto" ? (media.matches ? "dark" : "light") : state.theme;
  document.documentElement.dataset.theme = resolved;
  const labels: Record<Theme, string> = { auto: "◐ Auto", light: "☀ Light", dark: "☾ Dark" };
  el.themeToggle().textContent = labels[state.theme];
}

media.addEventListener("change", () => state.theme === "auto" && applyTheme());

// ---------------------------------------------------------------- tabs

function activeTab(): Tab | null {
  return state.tabs[state.active] ?? null;
}

function saveRepos(): void {
  localStorage.setItem("repos", JSON.stringify(state.tabs.map((t) => t.root)));
}

async function addRepo(path: string, activate: boolean): Promise<void> {
  try {
    const info = await api.resolveRepo(path);
    const existing = state.tabs.findIndex((t) => t.root === info.root);
    if (existing >= 0) {
      if (activate) setActive(existing);
      return;
    }
    const tab: Tab = {
      root: info.root,
      name: info.name,
      branch: info.branch,
      files: [],
      filesJson: "",
      error: null,
      filter: "",
      fileUi: new Map(),
    };
    state.tabs.push(tab);
    saveRepos();
    if (activate || state.tabs.length === 1) {
      setActive(state.tabs.length - 1);
    } else {
      renderTabs();
    }
    await refreshTab(tab, true);
  } catch (e) {
    console.warn(`could not open ${path}:`, e);
    renderAll();
  }
}

function closeTab(i: number): void {
  state.tabs.splice(i, 1);
  saveRepos();
  if (state.active >= state.tabs.length) state.active = Math.max(0, state.tabs.length - 1);
  renderAll();
}

function setActive(i: number): void {
  state.active = i;
  renderAll();
}

// ---------------------------------------------------------------- data

async function refreshTab(tab: Tab, force: boolean): Promise<void> {
  try {
    const changes = await api.getChanges(tab.root);
    const json = JSON.stringify(changes);
    tab.error = null;
    if (!force && json === tab.filesJson) return; // nothing new; keep scroll position
    tab.branch = changes.branch;
    tab.files = changes.files;
    tab.filesJson = json;
    tab.fileUi = new Map();
  } catch (e) {
    tab.error = String(e);
  }
  if (tab === activeTab()) renderAll();
}

function fileUi(tab: Tab, f: FileChange): FileUi {
  let ui = tab.fileUi.get(f.path);
  if (!ui) {
    ui = {
      collapsed: f.additions + f.deletions > LARGE_DIFF,
      rendered: false,
      rows: null,
      leftToks: null,
      rightToks: null,
      binary: f.binary,
    };
    tab.fileUi.set(f.path, ui);
  }
  return ui;
}

// ---------------------------------------------------------------- rendering

function renderAll(): void {
  renderTabs();
  renderSidebar();
  renderDiffs();
}

function renderTabs(): void {
  const bar = el.tabs();
  bar.textContent = "";
  state.tabs.forEach((tab, i) => {
    const t = document.createElement("div");
    t.className = "tab" + (i === state.active ? " active" : "");
    t.title = tab.root;
    const label = document.createElement("span");
    label.textContent = tab.name;
    t.appendChild(label);
    const close = document.createElement("button");
    close.className = "tab-close";
    close.textContent = "×";
    close.title = "Close tab";
    close.addEventListener("click", (e) => {
      e.stopPropagation();
      closeTab(i);
    });
    t.appendChild(close);
    t.addEventListener("click", () => setActive(i));
    bar.appendChild(t);
  });
}

function statusBadge(status: string): HTMLElement {
  const shown = status === "U" ? "A" : status[0];
  const badge = document.createElement("span");
  badge.className = `status status-${shown}`;
  badge.textContent = shown;
  if (status === "U") badge.title = "Untracked";
  return badge;
}

function renderSidebar(): void {
  const tab = activeTab();
  el.filter().value = tab?.filter ?? "";
  el.branch().textContent = "";
  const treeBox = el.tree();
  treeBox.textContent = "";
  if (!tab) return;

  const branch = el.branch();
  branch.innerHTML = `<span class="branch-icon">⎇</span>`;
  const name = document.createElement("span");
  name.className = "branch-name";
  name.textContent = tab.branch;
  branch.appendChild(name);
  const count = document.createElement("span");
  count.className = "file-count";
  count.textContent = `${visibleFiles(tab).length} changed`;
  branch.appendChild(count);

  if (tab.error) {
    const err = document.createElement("div");
    err.className = "error";
    err.textContent = tab.error;
    treeBox.appendChild(err);
    return;
  }
  const files = visibleFiles(tab);
  if (files.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted pad";
    empty.textContent = tab.filter ? "No files match the filter." : "Working tree clean — no changes.";
    treeBox.appendChild(empty);
    return;
  }
  treeBox.appendChild(renderDir(buildTree(files), true));
}

function visibleFiles(tab: Tab): FileChange[] {
  const q = tab.filter.trim().toLowerCase();
  if (!q) return tab.files;
  return tab.files.filter((f) => f.path.toLowerCase().includes(q));
}

function renderDir(dir: TreeDir, isRoot: boolean): HTMLElement {
  const box = document.createElement("div");
  box.className = isRoot ? "dir root" : "dir";

  if (!isRoot) {
    const header = document.createElement("div");
    header.className = "dir-row";
    header.innerHTML = `<span class="chev">▾</span><span class="dir-icon">🗀</span>`;
    const label = document.createElement("span");
    label.className = "dir-name";
    label.textContent = dir.name;
    header.appendChild(label);
    box.appendChild(header);
    header.addEventListener("click", () => {
      box.classList.toggle("closed");
      header.querySelector(".chev")!.textContent = box.classList.contains("closed") ? "▸" : "▾";
    });
  }

  const children = document.createElement("div");
  children.className = "dir-children";
  for (const sub of dir.dirs) children.appendChild(renderDir(sub, false));
  for (const f of dir.files) {
    const row = document.createElement("div");
    row.className = "file-row";
    row.dataset.path = f.file.path;
    row.appendChild(statusBadge(f.file.status));
    const label = document.createElement("span");
    label.className = "file-name";
    label.textContent = f.name;
    label.title = f.file.path;
    row.appendChild(label);
    row.addEventListener("click", () => {
      const card = el.diffs().querySelector(`[data-path="${CSS.escape(f.file.path)}"]`);
      card?.scrollIntoView({ block: "start" });
      el.tree().querySelectorAll(".file-row.selected").forEach((n) => n.classList.remove("selected"));
      row.classList.add("selected");
    });
    children.appendChild(row);
  }
  box.appendChild(children);
  return box;
}

let observer: IntersectionObserver | null = null;

function renderDiffs(): void {
  const tab = activeTab();
  const box = el.diffs();
  box.textContent = "";
  observer?.disconnect();
  if (!tab) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.innerHTML = `<p>No repository open.</p>`;
    const btn = document.createElement("button");
    btn.className = "btn";
    btn.textContent = "Open a repository…";
    btn.addEventListener("click", pickRepo);
    empty.appendChild(btn);
    box.appendChild(empty);
    return;
  }

  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer!.unobserve(entry.target);
        const path = (entry.target as HTMLElement).dataset.path!;
        const file = tab.files.find((f) => f.path === path);
        if (file) void fillBody(tab, file, entry.target as HTMLElement);
      }
    },
    { root: box, rootMargin: "600px 0px" },
  );

  for (const file of visibleFiles(tab)) {
    box.appendChild(buildCard(tab, file));
  }
}

function buildCard(tab: Tab, file: FileChange): HTMLElement {
  const ui = fileUi(tab, file);
  const card = document.createElement("section");
  card.className = "file-card" + (ui.collapsed ? " collapsed" : "");
  card.dataset.path = file.path;

  const header = document.createElement("header");
  header.className = "file-header";

  const chev = document.createElement("button");
  chev.className = "chev-btn";
  chev.textContent = ui.collapsed ? "▸" : "▾";
  header.appendChild(chev);

  const name = document.createElement("span");
  name.className = "file-title";
  name.textContent = file.old_path ? `${file.old_path} → ${file.path}` : file.path;
  header.appendChild(name);

  const stats = document.createElement("span");
  stats.className = "file-stats";
  stats.innerHTML = `<span class="added">+${file.additions}</span> <span class="removed">−${file.deletions}</span>`;
  header.appendChild(stats);

  const body = document.createElement("div");
  body.className = "file-body";
  body.innerHTML = `<div class="muted pad">Loading…</div>`;

  header.addEventListener("click", () => {
    ui.collapsed = !ui.collapsed;
    card.classList.toggle("collapsed", ui.collapsed);
    chev.textContent = ui.collapsed ? "▸" : "▾";
    if (!ui.collapsed && !ui.rendered) void fillBody(tab, file, card);
  });

  card.appendChild(header);
  card.appendChild(body);
  if (!ui.collapsed) observer!.observe(card);
  return card;
}

async function fillBody(tab: Tab, file: FileChange, card: HTMLElement): Promise<void> {
  const ui = fileUi(tab, file);
  const body = card.querySelector(".file-body") as HTMLElement;
  if (ui.rendered) return;
  ui.rendered = true;

  if (file.binary) {
    body.innerHTML = `<div class="muted pad">Binary file — no text diff.</div>`;
    return;
  }
  try {
    if (!ui.rows) {
      const text = await api.getDiff(tab.root, file);
      const parsed = parseUnifiedDiff(text);
      if (parsed.binary) {
        ui.binary = true;
        body.innerHTML = `<div class="muted pad">Binary file — no text diff.</div>`;
        return;
      }
      ui.rows = buildRows(parsed);
      const lang = langForPath(file.path);
      [ui.leftToks, ui.rightToks] = await Promise.all([
        tokenizeLines(ui.rows.leftLines, lang),
        tokenizeLines(ui.rows.rightLines, lang),
      ]);
    }
    if (ui.rows.hunks.length === 0) {
      body.innerHTML = `<div class="muted pad">No content changes (mode or whitespace only).</div>`;
      return;
    }
    body.innerHTML = renderFileBody(ui.rows, state.view, ui.leftToks, ui.rightToks);
  } catch (e) {
    ui.rendered = false;
    body.innerHTML = `<div class="error pad"></div>`;
    (body.firstChild as HTMLElement).textContent = String(e);
  }
}

/** Re-render already-materialized bodies after a view-mode switch. */
function rerenderBodies(): void {
  const tab = activeTab();
  if (!tab) return;
  el.diffs()
    .querySelectorAll<HTMLElement>(".file-card")
    .forEach((card) => {
      const ui = tab.fileUi.get(card.dataset.path!);
      if (ui?.rendered && ui.rows && ui.rows.hunks.length > 0) {
        (card.querySelector(".file-body") as HTMLElement).innerHTML = renderFileBody(
          ui.rows,
          state.view,
          ui.leftToks,
          ui.rightToks,
        );
      }
    });
}

// ---------------------------------------------------------------- events

async function pickRepo(): Promise<void> {
  const dir = await openDialog({ directory: true, title: "Open a git repository" });
  if (typeof dir === "string") await addRepo(dir, true);
}

function wireToolbar(): void {
  $("#add-repo").addEventListener("click", pickRepo);

  el.viewToggle().textContent = state.view === "split" ? "⫿⫿ Split" : "≡ Unified";
  el.viewToggle().addEventListener("click", () => {
    state.view = state.view === "split" ? "unified" : "split";
    localStorage.setItem("view", state.view);
    el.viewToggle().textContent = state.view === "split" ? "⫿⫿ Split" : "≡ Unified";
    rerenderBodies();
  });

  el.themeToggle().addEventListener("click", () => {
    const order: Theme[] = ["auto", "light", "dark"];
    state.theme = order[(order.indexOf(state.theme) + 1) % order.length];
    localStorage.setItem("theme", state.theme);
    applyTheme();
  });

  $("#refresh").addEventListener("click", () => {
    const tab = activeTab();
    if (tab) void refreshTab(tab, true);
  });

  el.filter().addEventListener("input", () => {
    const tab = activeTab();
    if (!tab) return;
    tab.filter = el.filter().value;
    renderSidebar();
    renderDiffs();
  });

  window.addEventListener("focus", () => {
    const tab = activeTab();
    if (tab) void refreshTab(tab, false);
  });
}

// ---------------------------------------------------------------- startup

async function init(): Promise<void> {
  applyTheme();
  wireToolbar();

  const saved: string[] = JSON.parse(localStorage.getItem("repos") ?? "[]");
  const startup = await api.startupPaths();
  for (const p of saved) await addRepo(p, false);
  for (const p of startup) await addRepo(p, true);
  if (state.tabs.length > 0 && !activeTab()) setActive(0);
  renderAll();
}

void init();
