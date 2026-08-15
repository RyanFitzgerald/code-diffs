import { diffWordsWithSpace } from "diff";

export type LineKind = "context" | "add" | "del";

export interface DiffLine {
  kind: LineKind;
  text: string;
  oldNo: number | null;
  newNo: number | null;
  /** Index into FileRows.leftLines (context/del) — set by buildRows. */
  leftIdx: number | null;
  /** Index into FileRows.rightLines (context/add) — set by buildRows. */
  rightIdx: number | null;
}

export interface Hunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

/** Lines of unchanged context revealed per hunk (above it) and after the last hunk. */
export interface Expansions {
  up: number[];
  bottom: number;
}

/** Remaining expandable lines per hunk (above it) and below the last hunk. */
export interface GapInfo {
  ups: number[];
  bottom: number;
}

export interface ParsedDiff {
  hunks: Hunk[];
  binary: boolean;
}

/** [start, end) character range to emphasize inside a line. */
export type Range = [number, number];

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export function parseUnifiedDiff(text: string): ParsedDiff {
  const hunks: Hunk[] = [];
  let binary = false;
  let cur: Hunk | null = null;
  let oldNo = 0;
  let newNo = 0;

  for (const raw of text.split("\n")) {
    const m = HUNK_RE.exec(raw);
    if (m) {
      oldNo = parseInt(m[1], 10);
      newNo = parseInt(m[3], 10);
      cur = { header: raw, oldStart: oldNo, newStart: newNo, lines: [] };
      hunks.push(cur);
      continue;
    }
    if (!cur) {
      if (raw.startsWith("Binary files ") || raw.startsWith("GIT binary patch")) {
        binary = true;
      }
      continue;
    }
    if (raw.startsWith("\\")) continue; // "\ No newline at end of file"
    const base = { leftIdx: null, rightIdx: null };
    if (raw.startsWith("+")) {
      cur.lines.push({ kind: "add", text: raw.slice(1), oldNo: null, newNo: newNo++, ...base });
    } else if (raw.startsWith("-")) {
      cur.lines.push({ kind: "del", text: raw.slice(1), oldNo: oldNo++, newNo: null, ...base });
    } else if (raw.startsWith(" ") || raw === "") {
      cur.lines.push({ kind: "context", text: raw.slice(1), oldNo: oldNo++, newNo: newNo++, ...base });
    }
    // Any other prefix (diff headers of a following file) ends nothing here
    // because we only ever parse a single file's diff.
  }
  return { hunks, binary };
}

function newEnd(h: Hunk): number {
  return h.newStart + h.lines.filter((l) => l.kind !== "del").length - 1;
}

function contextLine(oldNo: number, newNo: number, text: string): DiffLine {
  return { kind: "context", text, oldNo, newNo, leftIdx: null, rightIdx: null };
}

/**
 * Return a copy of the diff with revealed unchanged lines merged into the
 * hunks. `fileLines` is the file's current (new-side) content; gaps between
 * hunks are identical on both sides, so old-side numbers follow from the
 * per-hunk offset.
 */
export function applyExpansions(
  diff: ParsedDiff,
  fileLines: string[],
  exp: Expansions,
): ParsedDiff {
  const hunks: Hunk[] = [];
  for (const [i, hunk] of diff.hunks.entries()) {
    const delta = hunk.oldStart - hunk.newStart;
    const prevEnd = i === 0 ? 0 : newEnd(hunks[i - 1]);
    const gap = hunk.newStart - prevEnd - 1;
    const k = Math.min(exp.up[i] ?? 0, gap);
    const revealed: DiffLine[] = [];
    for (let n = hunk.newStart - k; n < hunk.newStart; n++) {
      revealed.push(contextLine(n + delta, n, fileLines[n - 1] ?? ""));
    }
    hunks.push({
      header: hunk.header,
      oldStart: hunk.oldStart - k,
      newStart: hunk.newStart - k,
      lines: [...revealed, ...hunk.lines],
    });
  }
  const last = hunks[hunks.length - 1];
  if (last && exp.bottom > 0) {
    const lastNew = newEnd(last);
    const lastOld = last.oldStart + last.lines.filter((l) => l.kind !== "add").length - 1;
    const delta = lastOld - lastNew;
    const k = Math.min(exp.bottom, fileLines.length - lastNew);
    for (let n = lastNew + 1; n <= lastNew + k; n++) {
      last.lines.push(contextLine(n + delta, n, fileLines[n - 1] ?? ""));
    }
  }
  return { hunks, binary: diff.binary };
}

/** How many unchanged lines could still be revealed around each hunk. */
export function gapInfo(diff: ParsedDiff, fileLines: string[] | null): GapInfo | null {
  if (!fileLines || diff.hunks.length === 0) return null;
  const ups = diff.hunks.map((h, i) => {
    const prevEnd = i === 0 ? 0 : newEnd(diff.hunks[i - 1]);
    return h.newStart - prevEnd - 1;
  });
  return { ups, bottom: Math.max(0, fileLines.length - newEnd(diff.hunks[diff.hunks.length - 1])) };
}

export interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
  leftEmph: Range[] | null;
  rightEmph: Range[] | null;
}

export interface UnifiedRow {
  line: DiffLine;
  emph: Range[] | null;
}

export interface FileRows {
  /** One entry per hunk, in order. */
  hunks: { header: string; split: SplitRow[]; unified: UnifiedRow[] }[];
  /** Old-side text lines (context + del) in render order, for highlighting. */
  leftLines: string[];
  /** New-side text lines (context + add) in render order. */
  rightLines: string[];
}

/**
 * Word-level diff between a paired removed/added line.
 * Returns null when the lines share too little to be worth emphasizing.
 */
function wordRanges(oldText: string, newText: string): { old: Range[]; new: Range[] } | null {
  const maxLen = Math.max(oldText.length, newText.length);
  if (maxLen === 0 || maxLen > 1000) return null;
  const parts = diffWordsWithSpace(oldText, newText);
  const oldRanges: Range[] = [];
  const newRanges: Range[] = [];
  let oldPos = 0;
  let newPos = 0;
  let common = 0;
  for (const p of parts) {
    const len = p.value.length;
    if (p.added) {
      newRanges.push([newPos, newPos + len]);
      newPos += len;
    } else if (p.removed) {
      oldRanges.push([oldPos, oldPos + len]);
      oldPos += len;
    } else {
      common += len;
      oldPos += len;
      newPos += len;
    }
  }
  // Mostly rewritten lines look better with plain full-line backgrounds.
  if (common < maxLen * 0.2) return null;
  return { old: mergeRanges(oldRanges), new: mergeRanges(newRanges) };
}

function mergeRanges(ranges: Range[]): Range[] {
  const out: Range[] = [];
  for (const r of ranges) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/** Build renderable rows (both layouts) from a parsed diff. */
export function buildRows(diff: ParsedDiff): FileRows {
  const out: FileRows = { hunks: [], leftLines: [], rightLines: [] };

  for (const hunk of diff.hunks) {
    const split: SplitRow[] = [];
    const unified: UnifiedRow[] = [];
    let i = 0;
    const lines = hunk.lines;

    while (i < lines.length) {
      const line = lines[i];
      if (line.kind === "context") {
        split.push({ left: line, right: line, leftEmph: null, rightEmph: null });
        unified.push({ line, emph: null });
        i++;
        continue;
      }
      // Collect a run of deletions followed by a run of additions.
      const dels: DiffLine[] = [];
      const adds: DiffLine[] = [];
      while (i < lines.length && lines[i].kind === "del") dels.push(lines[i++]);
      while (i < lines.length && lines[i].kind === "add") adds.push(lines[i++]);

      const paired = Math.min(dels.length, adds.length);
      const emphs: ({ old: Range[]; new: Range[] } | null)[] = [];
      for (let k = 0; k < paired; k++) {
        emphs.push(wordRanges(dels[k].text, adds[k].text));
      }
      for (const [k, d] of dels.entries()) {
        unified.push({ line: d, emph: k < paired ? (emphs[k]?.old ?? null) : null });
      }
      for (const [k, a] of adds.entries()) {
        unified.push({ line: a, emph: k < paired ? (emphs[k]?.new ?? null) : null });
      }
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
        split.push({
          left: dels[k] ?? null,
          right: adds[k] ?? null,
          leftEmph: k < paired ? (emphs[k]?.old ?? null) : null,
          rightEmph: k < paired ? (emphs[k]?.new ?? null) : null,
        });
      }
    }

    for (const l of lines) {
      if (l.kind !== "add") {
        l.leftIdx = out.leftLines.length;
        out.leftLines.push(l.text);
      }
      if (l.kind !== "del") {
        l.rightIdx = out.rightLines.length;
        out.rightLines.push(l.text);
      }
    }
    out.hunks.push({ header: hunk.header, split, unified });
  }
  return out;
}
