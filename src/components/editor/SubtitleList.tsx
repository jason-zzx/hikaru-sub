import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from "react";
import {
  deleteCuesById,
  duplicateCues,
  insertCueRelative,
  mergeSelectedCues,
  splitCueAtTime,
  swapSelectedCues,
  type CueListActionResult,
} from "../../services/editorActions";
import {
  copyCuesToSystemClipboard,
  cutCuesToSystemClipboard,
  pasteCuesFromSystemClipboard,
} from "../../services/subtitleClipboard";
import { useEditorViewStore } from "../../stores/editorViewStore";
import { useProjectStore } from "../../stores/projectStore";
import { usePlaybackStore } from "../../stores/playbackStore";
import { formatAssTime } from "@/lib/ass";
import type { SubtitleCue } from "../../types";
import type { EditorToastVariant } from "./EditorToast";
import {
  CUE_LIST_COLUMN_LABELS,
  getCueListColumnVisibility,
  type CueListColumn,
} from "./cueListColumns";
import { collectOverlappingCueIds } from "../../utils/subtitleQc";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "../ui/context-menu";

const ROW_HEIGHT = 28;
const OVERSCAN = 8;

type SubtitleListNotify = (variant: EditorToastVariant, text: string) => void;

interface SubtitleListProps {
  onNotify?: SubtitleListNotify;
  onCommitPendingTimeDraft?: () => void;
  onRequestShiftTimes?: (selectedCueIds: string[]) => void;
}

interface ContextMenuState {
  targetId: string;
  selectedCueIds: string[];
  /** 打开菜单时刻的播放头快照：按钮可用性与实际分割点都用它，菜单挂起期间播放继续也不分裂 */
  playheadMs: number;
  /** 打开菜单时刻的分割可用性快照：按严格开区间 (startMs, endMs) 判定 */
  canSplitTarget: boolean;
}

function renderCellValue(column: CueListColumn, cue: SubtitleCue, index: number): string {
  switch (column) {
    case "index":
      return String(index + 1);
    case "layer":
      return String(cue.layer);
    case "start":
      return formatAssTime(cue.startMs);
    case "end":
      return formatAssTime(cue.endMs);
    case "style":
      return cue.style;
    case "name":
      return cue.name ?? "";
    case "marginL":
      return String(cue.marginL ?? 0);
    case "marginR":
      return String(cue.marginR ?? 0);
    case "marginV":
      return String(cue.marginV ?? 0);
    case "effect":
      return cue.effect ?? "";
    case "text":
      return cue.primaryText.replace(/\n/g, " ");
  }
}

function isNumericColumn(column: CueListColumn): boolean {
  return (
    column === "index" ||
    column === "layer" ||
    column === "start" ||
    column === "end" ||
    column.startsWith("margin")
  );
}

export function SubtitleList({
  onNotify,
  onCommitPendingTimeDraft,
  onRequestShiftTimes,
}: SubtitleListProps) {
  const cues = useProjectStore((s) => s.cues);
  const replaceCues = useProjectStore((s) => s.replaceCues);
  const assStyles = useProjectStore((s) => s.assStyles);
  const selectedCueId = usePlaybackStore((s) => s.selectedCueId);
  const selectedCueIds = usePlaybackStore((s) => s.selectedCueIds);
  // 播放期间整表重渲染频率 = 字幕边界频率（activeCueIds 内容变化），不按帧订阅时间
  const activeCueIds = usePlaybackStore((s) => s.activeCueIds);
  const setSelectedCueId = usePlaybackStore((s) => s.setSelectedCueId);
  const setSelectedCueIds = usePlaybackStore((s) => s.setSelectedCueIds);
  const requestSeek = usePlaybackStore((s) => s.requestSeek);
  const setSegmentPlayback = usePlaybackStore((s) => s.setSegmentPlayback);
  // 边界频率重渲染（activeCueIds 变化）不重算样式集合与列可见性
  const knownStyleNames = useMemo(
    () => new Set(assStyles.map((style) => style.name)),
    [assStyles],
  );
  const columnVisibility = useMemo(() => getCueListColumnVisibility(cues), [cues]);
  const overlappingIds = useMemo(
    () => collectOverlappingCueIds(cues, selectedCueId),
    [cues, selectedCueId],
  );

  const listRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const documentEpoch = useProjectStore((s) => s.documentEpoch);
  const hasCues = cues.length > 0;
  const [firstRow, setFirstRow] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT) + 1;
  const first = Math.min(firstRow, Math.max(0, cues.length - visibleCount));
  const start = Math.max(0, first - OVERSCAN);
  const end = Math.min(cues.length, first + visibleCount + OVERSCAN);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const skipNextAutoScrollRef = useRef(false);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const savedScrollTop = useEditorViewStore.getState().listScrollTop;
    skipNextAutoScrollRef.current = savedScrollTop !== null;
    list.scrollTop = savedScrollTop ?? 0;
    setFirstRow(Math.floor(list.scrollTop / ROW_HEIGHT));
    const measure = () => setViewportHeight(list.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [documentEpoch, hasCues]);

  useEffect(() => {
    if (skipNextAutoScrollRef.current) {
      skipNextAutoScrollRef.current = false;
      return;
    }

    const list = listRef.current;
    if (!list || !selectedCueId) return;
    const headerHeight = headerRef.current?.offsetHeight ?? 0;
    const item = selectedRef.current;
    if (item) {
      const listRect = list.getBoundingClientRect();
      const itemRect = item.getBoundingClientRect();
      if (itemRect.top < listRect.top + headerHeight || itemRect.bottom > listRect.bottom) {
        item.scrollIntoView({ block: "center", behavior: "smooth" });
      }
      return;
    }

    // 跨窗口定位时目标行尚未挂载，直接按文档索引跳转。
    const index = useProjectStore.getState().cues.findIndex((cue) => cue.id === selectedCueId);
    if (index < 0) return;
    list.scrollTop = Math.max(0, index * ROW_HEIGHT - (list.clientHeight - headerHeight - ROW_HEIGHT) / 2);
    setFirstRow(Math.floor(list.scrollTop / ROW_HEIGHT));
  }, [selectedCueId, documentEpoch, hasCues]);

  const applyCueListResult = (result: CueListActionResult | null): boolean => {
    if (!result) return false;
    replaceCues(result.cues);
    setSelectedCueIds(result.selectedCueIds);
    const nextSelected = result.cues.find((cue) =>
      result.selectedCueIds.includes(cue.id),
    );
    if (nextSelected) requestSeek(nextSelected.startMs);
    else setSegmentPlayback(null);
    return true;
  };

  const selectCueRange = useCallback(
    (targetId: string): string[] | null => {
      const { cues } = useProjectStore.getState();
      const anchorId =
        useEditorViewStore.getState().selectionAnchorId ?? selectedCueId;
      const anchorIndex = anchorId
        ? cues.findIndex((cue) => cue.id === anchorId)
        : -1;
      const targetIndex = cues.findIndex((cue) => cue.id === targetId);
      if (anchorIndex < 0 || targetIndex < 0) return null;

      const startIndex = Math.min(anchorIndex, targetIndex);
      const endIndex = Math.max(anchorIndex, targetIndex);
      const range = cues.slice(startIndex, endIndex + 1).map((cue) => cue.id);
      return targetIndex >= anchorIndex ? range : range.reverse();
    },
    [selectedCueId],
  );

  // 行回调保持稳定标识（不依赖 activeCueIds），memo Row 在边界重渲染时才能 bail out
  const handleCueClick = useCallback(
    (cue: SubtitleCue, event: MouseEvent<HTMLDivElement>) => {
      setContextMenu(null);

      if (event.shiftKey) {
        event.preventDefault();
        const range = selectCueRange(cue.id);
        if (range) {
          setSelectedCueIds(range);
        } else {
          setSelectedCueId(cue.id);
          useEditorViewStore.setState({ selectionAnchorId: cue.id });
        }
      } else if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const selectedSet = new Set(selectedCueIds);
        if (selectedSet.has(cue.id)) {
          selectedSet.delete(cue.id);
        } else {
          selectedSet.add(cue.id);
        }
        setSelectedCueIds([...selectedSet]);
        useEditorViewStore.setState({ selectionAnchorId: cue.id });
      } else {
        setSelectedCueId(cue.id);
        useEditorViewStore.setState({ selectionAnchorId: cue.id });
      }

      requestSeek(cue.startMs);
    },
    [
      requestSeek,
      selectCueRange,
      selectedCueIds,
      setSelectedCueId,
      setSelectedCueIds,
    ],
  );

  const handleCueContextMenu = useCallback(
    (cue: SubtitleCue) => {
      const isSelected = selectedCueIds.includes(cue.id);
      const menuSelectionIds = isSelected ? selectedCueIds : [cue.id];
      if (!isSelected) {
        onCommitPendingTimeDraft?.();
        setSelectedCueId(cue.id);
      }
      useEditorViewStore.setState({ selectionAnchorId: cue.id });
      // 分割动作（splitCueAtTime）要求分割点严格位于 (startMs, endMs) 开区间；
      // activeCueIds 是闭区间命中口径，播放头恰在行首/行尾时会「可点但必失败」。
      // 菜单打开是离散事件，直接读即时播放时间做同口径判定即可（无性能问题）。
      const playheadMs = Math.round(usePlaybackStore.getState().currentTimeMs);
      setContextMenu({
        targetId: cue.id,
        selectedCueIds: menuSelectionIds,
        playheadMs,
        canSplitTarget: playheadMs > cue.startMs && playheadMs < cue.endMs,
      });
    },
    [onCommitPendingTimeDraft, selectedCueIds, setSelectedCueId],
  );

  const getActionSelectionIds = () => {
    if (contextMenu) return contextMenu.selectedCueIds;
    if (selectedCueIds.length > 0) return selectedCueIds;
    return selectedCueId ? [selectedCueId] : [];
  };

  const getActionTargetId = () => contextMenu?.targetId ?? selectedCueId;

  const runMenuAction = (action: () => boolean, failureText: string) => {
    setContextMenu(null);
    if (!action()) onNotify?.("error", failureText);
  };

  const runAsyncMenuAction = (
    action: () => Promise<boolean>,
    failureText: string,
  ) => {
    setContextMenu(null);
    void action().then((ok) => {
      if (!ok) onNotify?.("error", failureText);
    });
  };

  const copySelectedRows = async (): Promise<boolean> => {
    const result = await copyCuesToSystemClipboard(cues, getActionSelectionIds());
    if (!result.ok) {
      onNotify?.("error", result.error);
      return false;
    }
    onNotify?.("info", `已复制 ${result.count} 行字幕`);
    return true;
  };

  const cutSelectedRows = async (): Promise<boolean> => {
    const selectionIds = getActionSelectionIds();
    const result = await cutCuesToSystemClipboard(cues, selectionIds);
    if (!result.ok) {
      onNotify?.("error", result.error);
      return false;
    }
    return applyCueListResult(result.listResult);
  };

  const pasteRows = async (): Promise<boolean> => {
    const result = await pasteCuesFromSystemClipboard(cues, getActionTargetId());
    if (!result.ok) {
      if (result.error) onNotify?.("error", result.error);
      return false;
    }
    return applyCueListResult(result.listResult);
  };

  // 可用性用菜单打开时的严格开区间快照（activeCueIds 仅用于行高亮）；
  // 精确分割点仍在动作时经 getState 取即时时间
  const canSplitTarget = contextMenu?.canSplitTarget ?? false;
  const actionSelectionIds = getActionSelectionIds();

  if (cues.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        暂无字幕
      </div>
    );
  }

  const { columns, gridTemplate } = columnVisibility;

  return (
    <div
      ref={listRef}
      onScroll={(event) => {
        const { scrollTop } = event.currentTarget;
        setFirstRow(Math.floor(scrollTop / ROW_HEIGHT));
        useEditorViewStore.setState({ listScrollTop: scrollTop });
      }}
      className="h-full overflow-auto select-none px-2 [overflow-anchor:none]"
    >
      <ContextMenu
        modal={false}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setContextMenu(null);
        }}
      >
        <ContextMenuTrigger asChild>
          {/* One shared grid so max-content / fit-content tracks align header + rows. */}
          <div
            className="grid gap-x-2"
            style={{ gridTemplateColumns: gridTemplate }}
            onContextMenu={(event) => {
              if (
                !(event.target as HTMLElement | null)?.closest("[data-cue-id]")
              ) {
                event.preventDefault();
              }
            }}
          >
            {/* Full-span sticky bar so gap-x does not let body content bleed through. */}
            <div ref={headerRef} className="sticky top-0 z-10 col-span-full grid grid-cols-subgrid border-b border-border bg-card">
              {columns.map((column) => (
                <div
                  key={`header-${column}`}
                  className={`py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground ${
                    isNumericColumn(column) ? "truncate text-center" : "truncate"
                  }`}
                >
                  {CUE_LIST_COLUMN_LABELS[column]}
                </div>
              ))}
            </div>

            <div aria-hidden className="col-span-full" style={{ height: start * ROW_HEIGHT }} />
            {cues.slice(start, end).map((cue, offset) => {
              const index = start + offset;
              const isSelected =
                selectedCueIds.includes(cue.id) || cue.id === selectedCueId;
              return (
                <SubtitleRow
                  key={cue.id}
                  cue={cue}
                  index={index}
                  columns={columns}
                  isSelected={isSelected}
                  isOverlap={!isSelected && overlappingIds.has(cue.id)}
                  isPlaybackActive={!isSelected && activeCueIds.includes(cue.id)}
                  styleMissing={
                    assStyles.length > 0 && !knownStyleNames.has(cue.style)
                  }
                  rowRef={cue.id === selectedCueId ? selectedRef : null}
                  onCueClick={handleCueClick}
                  onCueContextMenu={handleCueContextMenu}
                />
              );
            })}
            <div aria-hidden className="col-span-full" style={{ height: (cues.length - end) * ROW_HEIGHT }} />
          </div>
        </ContextMenuTrigger>

        {contextMenu ? (
          <ContextMenuContent className="min-w-44">
            <ContextMenuItem
              onSelect={() =>
                runMenuAction(
                  () =>
                    applyCueListResult(
                      insertCueRelative(cues, contextMenu.targetId, "before"),
                    ),
                  "无法在该位置插入字幕",
                )
              }
            >
              插入（之前）
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() =>
                runMenuAction(
                  () =>
                    applyCueListResult(
                      insertCueRelative(cues, contextMenu.targetId, "after"),
                    ),
                  "无法在该位置插入字幕",
                )
              }
            >
              插入（之后）
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() =>
                runMenuAction(
                  () =>
                    applyCueListResult(duplicateCues(cues, actionSelectionIds)),
                  "无法重复所选字幕",
                )
              }
            >
              重复行
            </ContextMenuItem>
            <ContextMenuItem
              disabled={!canSplitTarget}
              onSelect={() =>
                runMenuAction(
                  () =>
                    applyCueListResult(
                      splitCueAtTime(
                        cues,
                        contextMenu.targetId,
                        contextMenu.playheadMs,
                      ),
                    ),
                  "当前帧不在该字幕范围内",
                )
              }
            >
              在当前帧后分割行
            </ContextMenuItem>
            <ContextMenuItem
              variant="destructive"
              onSelect={() =>
                runMenuAction(
                  () =>
                    applyCueListResult(deleteCuesById(cues, actionSelectionIds)),
                  "无法删除所选字幕",
                )
              }
            >
              删除行
            </ContextMenuItem>

            <ContextMenuSeparator />

            <ContextMenuItem
              onSelect={() =>
                runAsyncMenuAction(copySelectedRows, "没有可复制的字幕行")
              }
            >
              复制行
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() =>
                runAsyncMenuAction(cutSelectedRows, "没有可剪切的字幕行")
              }
            >
              剪切行
            </ContextMenuItem>
            <ContextMenuItem
              onSelect={() => runAsyncMenuAction(pasteRows, "没有可粘贴的字幕行")}
            >
              粘贴行
            </ContextMenuItem>

            <ContextMenuSeparator />

            <ContextMenuItem
              onSelect={() => {
                const selectionSnapshot = [...contextMenu.selectedCueIds];
                setContextMenu(null);
                onRequestShiftTimes?.(selectionSnapshot);
              }}
            >
              平移时间轴
            </ContextMenuItem>

            <ContextMenuSeparator />

            <ContextMenuItem
              disabled={actionSelectionIds.length !== 2}
              onSelect={() =>
                runMenuAction(
                  () =>
                    applyCueListResult(swapSelectedCues(cues, actionSelectionIds)),
                  "互换行需要刚好选中 2 行",
                )
              }
            >
              互换行
            </ContextMenuItem>
            <ContextMenuItem
              disabled={actionSelectionIds.length < 2}
              onSelect={() =>
                runMenuAction(
                  () =>
                    applyCueListResult(
                      mergeSelectedCues(cues, actionSelectionIds, "concat"),
                    ),
                  "合并行需要至少选中 2 行",
                )
              }
            >
              合并（连接）
            </ContextMenuItem>
            <ContextMenuItem
              disabled={actionSelectionIds.length < 2}
              onSelect={() =>
                runMenuAction(
                  () =>
                    applyCueListResult(
                      mergeSelectedCues(cues, actionSelectionIds, "keep-first"),
                    ),
                  "合并行需要至少选中 2 行",
                )
              }
            >
              合并（保留首行）
            </ContextMenuItem>
          </ContextMenuContent>
        ) : null}
      </ContextMenu>
    </div>
  );
}

interface SubtitleRowProps {
  cue: SubtitleCue;
  index: number;
  columns: CueListColumn[];
  isSelected: boolean;
  isOverlap: boolean;
  isPlaybackActive: boolean;
  styleMissing: boolean;
  rowRef: RefObject<HTMLDivElement | null> | null;
  onCueClick: (cue: SubtitleCue, event: MouseEvent<HTMLDivElement>) => void;
  onCueContextMenu: (cue: SubtitleCue) => void;
}

/**
 * 单行字幕：memo 化，播放边界（activeCueIds）变化时只重渲染进入/离开的行。
 * props 保持值语义：cue 引用来自 store（未编辑行引用稳定）、布尔标记与
 * 稳定回调，其余行浅比较 bail out。
 */
const SubtitleRow = memo(function SubtitleRow({
  cue,
  index,
  columns,
  isSelected,
  isOverlap,
  isPlaybackActive,
  styleMissing,
  rowRef,
  onCueClick,
  onCueContextMenu,
}: SubtitleRowProps) {
  return (
    <div
      ref={rowRef}
      data-cue-id={cue.id}
      style={{ height: ROW_HEIGHT }}
      onClick={(event) => onCueClick(cue, event)}
      onContextMenu={() => onCueContextMenu(cue)}
      className={`col-span-full grid cursor-pointer grid-cols-subgrid items-center rounded py-1 text-sm transition-colors ${
        isSelected
          ? "bg-primary/10"
          : isOverlap
            ? "bg-destructive/10 text-destructive hover:bg-destructive/15"
            : isPlaybackActive
              ? "bg-success/10"
              : "hover:bg-muted"
      } ${
        isPlaybackActive
          ? "ring-1 ring-inset ring-success/35"
          : isSelected
            ? "ring-1 ring-inset ring-primary/40"
            : isOverlap
              ? "ring-1 ring-inset ring-destructive/35"
              : ""
      }`}
    >
      {columns.map((column) => {
        const value = renderCellValue(column, cue, index);
        const mono =
          column === "start" ||
          column === "end" ||
          column === "index" ||
          column === "layer" ||
          column.startsWith("margin");
        const warnStyle = column === "style" && styleMissing;
        return (
          <div
            key={column}
            title={value.trim() === "" ? undefined : value}
            className={`min-w-0 truncate whitespace-nowrap ${
              mono
                ? `font-mono text-xs ${isOverlap ? "" : "text-muted-foreground"}`
                : ""
            } ${
              column === "index" ||
              column === "layer" ||
              column.startsWith("margin")
                ? "text-center"
                : ""
            } ${
              warnStyle
                ? "text-warning"
                : isOverlap
                  ? ""
                  : column === "text"
                    ? "text-foreground"
                    : column === "style"
                      ? "text-muted-foreground"
                      : ""
            }`}
          >
            {value || (column === "text" ? "" : "\u00A0")}
          </div>
        );
      })}
    </div>
  );
});
