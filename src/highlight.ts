import {
  createHighlighter,
  bundledLanguages,
  type Highlighter,
  type ThemedToken,
} from "shiki";

const LIGHT = "github-light-default";
const DARK = "github-dark-default";

let highlighterPromise: Promise<Highlighter> | null = null;

function getHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({ themes: [LIGHT, DARK], langs: [] });
  }
  return highlighterPromise;
}

const EXT_TO_LANG: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  rs: "rust",
  py: "python",
  rb: "ruby",
  go: "go",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  fish: "fish",
  ps1: "powershell",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  sass: "sass",
  less: "less",
  json: "json",
  jsonc: "jsonc",
  yml: "yaml",
  yaml: "yaml",
  toml: "toml",
  xml: "xml",
  svg: "xml",
  md: "markdown",
  markdown: "markdown",
  sql: "sql",
  graphql: "graphql",
  gql: "graphql",
  vue: "vue",
  svelte: "svelte",
  dockerfile: "docker",
  lua: "lua",
  r: "r",
  dart: "dart",
  ex: "elixir",
  exs: "elixir",
  erl: "erlang",
  hs: "haskell",
  scala: "scala",
  clj: "clojure",
  zig: "zig",
  proto: "proto",
  tf: "terraform",
  ini: "ini",
  conf: "ini",
  diff: "diff",
  cmake: "cmake",
  make: "make",
  mk: "make",
  tex: "latex",
};

const NAME_TO_LANG: Record<string, string> = {
  dockerfile: "docker",
  makefile: "make",
  cmakelists_txt: "cmake",
};

export function langForPath(path: string): string | null {
  const file = path.split("/").pop() ?? path;
  const byName = NAME_TO_LANG[file.toLowerCase().replace(/\./g, "_")];
  if (byName) return byName;
  const ext = file.includes(".") ? file.split(".").pop()!.toLowerCase() : "";
  const lang = EXT_TO_LANG[ext] ?? (ext in bundledLanguages ? ext : null);
  return lang && lang in bundledLanguages ? lang : null;
}

/**
 * Tokenize the given lines as one document with the dual GitHub themes.
 * Returns one token array per input line, or null when highlighting is
 * skipped (unknown language or oversized input).
 */
export async function tokenizeLines(
  lines: string[],
  lang: string | null,
): Promise<ThemedToken[][] | null> {
  if (!lang) return null;
  if (lines.length > 5000) return null;
  const code = lines.join("\n");
  if (code.length > 500_000) return null;
  try {
    const hl = await getHighlighter();
    if (!hl.getLoadedLanguages().includes(lang)) {
      await hl.loadLanguage(lang as keyof typeof bundledLanguages);
    }
    const result = hl.codeToTokens(code, {
      lang: lang as keyof typeof bundledLanguages,
      themes: { light: LIGHT, dark: DARK },
      defaultColor: "light",
    });
    return result.tokens;
  } catch {
    return null;
  }
}

/** Inline style string for a themed token (light color + dark CSS variable). */
export function tokenStyle(token: ThemedToken): string {
  const s = token.htmlStyle;
  if (s && typeof s === "object") {
    return Object.entries(s)
      .map(([k, v]) => `${k}:${v}`)
      .join(";");
  }
  if (typeof s === "string") return s;
  return token.color ? `color:${token.color}` : "";
}
