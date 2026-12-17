import type { SubtitleCue } from "@/lib/ass";

export type OptionalDialogueColumn =
  | "layer"
  | "name"
  | "marginL"
  | "marginR"
  | "marginV"
  | "effect";

export type CueListColumn =
  | "index"
  | OptionalDialogueColumn
  | "start"
  | "end"
  | "style"
  | "text";

/**
 * Grid track sizes for each column.
 * Start/end hug ASS time `H:MM:SS.cc`; style hugs content (cap long names);
 * text takes the leftover space.
 */
const COLUMN_TRACK: Record<CueListColumn, string> = {
  index: "2.5rem",
  layer: "3rem",
  start: "max-content",
  end: "max-content",
  style: "fit-content(6rem)",
  name: "minmax(3.5rem, 6rem)",
  marginL: "3.25rem",
  marginR: "3.25rem",
  marginV: "3.25rem",
  effect: "minmax(3.5rem, 6rem)",
  text: "minmax(0, 1fr)",
};

export interface CueListColumnVisibility {
  columns: CueListColumn[];
  gridTemplate: string;
}

function isNonEmpty(value: string | undefined): boolean {
  return (value ?? "").trim() !== "";
}

// 六个可选列最多 64 种组合；正文变化时复用列引用，避免所有 memo 行失效。
const layouts = new Map<string, CueListColumnVisibility>();

/** Document-level optional Dialogue columns in ASS Format order. */
export function getCueListColumnVisibility(
  cues: SubtitleCue[],
): CueListColumnVisibility {
  const columns: CueListColumn[] = ["index"];
  if (cues.some((cue) => cue.layer !== 0)) columns.push("layer");
  columns.push("start", "end", "style");
  if (cues.some((cue) => isNonEmpty(cue.name))) columns.push("name");
  if (cues.some((cue) => (cue.marginL ?? 0) !== 0)) columns.push("marginL");
  if (cues.some((cue) => (cue.marginR ?? 0) !== 0)) columns.push("marginR");
  if (cues.some((cue) => (cue.marginV ?? 0) !== 0)) columns.push("marginV");
  if (cues.some((cue) => isNonEmpty(cue.effect))) columns.push("effect");
  columns.push("text");

  const layoutKey = columns.join(",");
  const cached = layouts.get(layoutKey);
  if (cached) return cached;

  const layout = {
    columns,
    gridTemplate: columns.map((col) => COLUMN_TRACK[col]).join(" "),
  };
  layouts.set(layoutKey, layout);
  return layout;
}

export const CUE_LIST_COLUMN_LABELS: Record<CueListColumn, string> = {
  index: "#",
  layer: "Layer",
  start: "开始",
  end: "结束",
  style: "样式",
  name: "Name",
  marginL: "MarginL",
  marginR: "MarginR",
  marginV: "MarginV",
  effect: "Effect",
  text: "文本",
};
