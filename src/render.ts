import type { ThemedToken } from "shiki";
import type { FileRows, Range, DiffLine, GapInfo } from "./diff";
import { tokenStyle } from "./highlight";

export type ViewMode = "split" | "unified";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Render one code line as HTML. Splits syntax tokens at word-diff
 * boundaries so emphasized ranges get the `.wd` background.
 */
function renderCode(
  text: string,
  tokens: ThemedToken[] | null,
  emph: Range[] | null,
): string {
  if (text === "") return "\n";
  const toks: { content: string; style: string }[] = tokens
    ? tokens.map((t) => ({ content: t.content, style: tokenStyle(t) }))
    : [{ content: text, style: "" }];

  let html = "";
  let pos = 0;
  for (const tok of toks) {
    const start = pos;
    const end = pos + tok.content.length;
    pos = end;
    if (!emph || emph.length === 0) {
      html += span(tok.content, tok.style, false);
      continue;
    }
    // Cut the token at emphasis boundaries.
    let cursor = start;
    for (const [a, b] of emph) {
      if (b <= cursor || a >= end) continue;
      const from = Math.max(a, cursor);
      const to = Math.min(b, end);
      if (from > cursor) {
        html += span(tok.content.slice(cursor - start, from - start), tok.style, false);
      }
      html += span(tok.content.slice(from - start, to - start), tok.style, true);
      cursor = to;
    }
    if (cursor < end) {
      html += span(tok.content.slice(cursor - start), tok.style, false);
    }
  }
  return html;
}

function span(content: string, style: string, emphasized: boolean): string {
  if (content === "") return "";
  const cls = emphasized ? ' class="tok wd"' : ' class="tok"';
  const st = style ? ` style="${style}"` : "";
  return `<span${cls}${st}>${escapeHtml(content)}</span>`;
}

function sideTokens(
  line: DiffLine,
  side: "left" | "right",
  leftToks: ThemedToken[][] | null,
  rightToks: ThemedToken[][] | null,
): ThemedToken[] | null {
  if (side === "left") {
    return line.leftIdx !== null && leftToks ? (leftToks[line.leftIdx] ?? null) : null;
  }
  return line.rightIdx !== null && rightToks ? (rightToks[line.rightIdx] ?? null) : null;
}

const KIND_CLASS = { context: "ctx", add: "add", del: "del" } as const;

/** Hunk header row, with an expand-up control when unchanged lines are hidden above. */
function hunkRow(header: string, hunkIdx: number, cols: number, gaps: GapInfo | null): string {
  const remaining = gaps?.ups[hunkIdx] ?? 0;
  const btn =
    remaining > 0
      ? `<button class="expand-btn" data-dir="up" data-hunk="${hunkIdx}" ` +
        `title="Show ${Math.min(20, remaining)} more lines">⇡</button>`
      : "";
  return `<tr class="hunk"><td colspan="${cols}">${btn}${escapeHtml(header)}</td></tr>`;
}

function bottomRow(cols: number, gaps: GapInfo | null): string {
  if (!gaps || gaps.bottom <= 0) return "";
  return (
    `<tr class="hunk"><td colspan="${cols}">` +
    `<button class="expand-btn" data-dir="down" data-hunk="-1" ` +
    `title="Show ${Math.min(20, gaps.bottom)} more lines">⇣</button>` +
    `<span class="gap-note">${gaps.bottom} unchanged lines below</span></td></tr>`
  );
}

export function renderFileBody(
  rows: FileRows,
  view: ViewMode,
  leftToks: ThemedToken[][] | null,
  rightToks: ThemedToken[][] | null,
  gaps: GapInfo | null,
): string {
  return view === "split"
    ? renderSplit(rows, leftToks, rightToks, gaps)
    : renderUnified(rows, leftToks, rightToks, gaps);
}

function renderSplit(
  rows: FileRows,
  leftToks: ThemedToken[][] | null,
  rightToks: ThemedToken[][] | null,
  gaps: GapInfo | null,
): string {
  let html =
    '<table class="diff split"><colgroup><col class="c-num"><col class="c-code">' +
    '<col class="c-num"><col class="c-code"></colgroup><tbody>';
  for (const [i, hunk] of rows.hunks.entries()) {
    html += hunkRow(hunk.header, i, 4, gaps);
    for (const row of hunk.split) {
      html += "<tr>";
      html += sideCells(row.left, "left", row.leftEmph, leftToks, rightToks);
      html += sideCells(row.right, "right", row.rightEmph, leftToks, rightToks);
      html += "</tr>";
    }
  }
  return html + bottomRow(4, gaps) + "</tbody></table>";
}

function sideCells(
  line: DiffLine | null,
  side: "left" | "right",
  emph: Range[] | null,
  leftToks: ThemedToken[][] | null,
  rightToks: ThemedToken[][] | null,
): string {
  if (!line) {
    return '<td class="num empty"></td><td class="code empty"></td>';
  }
  const cls = KIND_CLASS[line.kind];
  const no = side === "left" ? line.oldNo : line.newNo;
  const marker = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
  const code = renderCode(line.text, sideTokens(line, side, leftToks, rightToks), emph);
  return (
    `<td class="num ${cls}">${no ?? ""}</td>` +
    `<td class="code ${cls}"><span class="marker">${marker}</span>${code}</td>`
  );
}

function renderUnified(
  rows: FileRows,
  leftToks: ThemedToken[][] | null,
  rightToks: ThemedToken[][] | null,
  gaps: GapInfo | null,
): string {
  let html =
    '<table class="diff unified"><colgroup><col class="c-num"><col class="c-num">' +
    '<col class="c-code"></colgroup><tbody>';
  for (const [i, hunk] of rows.hunks.entries()) {
    html += hunkRow(hunk.header, i, 3, gaps);
    for (const row of hunk.unified) {
      const line = row.line;
      const cls = KIND_CLASS[line.kind];
      const side = line.kind === "del" ? "left" : "right";
      const marker = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
      const code = renderCode(
        line.text,
        sideTokens(line, side, leftToks, rightToks),
        row.emph,
      );
      html +=
        `<tr><td class="num ${cls}">${line.oldNo ?? ""}</td>` +
        `<td class="num ${cls}">${line.newNo ?? ""}</td>` +
        `<td class="code ${cls}"><span class="marker">${marker}</span>${code}</td></tr>`;
    }
  }
  return html + bottomRow(3, gaps) + "</tbody></table>";
}
