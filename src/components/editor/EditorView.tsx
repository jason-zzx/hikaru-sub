import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useEditorHotkeys } from "../../hooks/useEditorHotkeys";
import {
  selectCueAndSeek,
  shiftCueTimes,
  type CueTimeShiftTarget,
} from "../../services/editorActions";
import { importExternalSubtitle } from "../../services/openVideo";
import { useEditorViewStore } from "../../stores/editorViewStore";
import { useProjectStore } from "../../stores/projectStore";
import { usePlaybackStore } from "../../stores/playbackStore";
import { useUiStore } from "../../stores/uiStore";
import { VideoPlayer } from "../player/VideoPlayer";
import { PlaybackControls } from "../player/PlaybackControls";
import { SubtitleList } from "./SubtitleList";
import {
  SubtitleFindPanel,
  type SubtitleFindPanelHandle,
} from "./SubtitleFindPanel";
import {
  SubtitleEditor,
  type SubtitleEditorHistoryHandle,
} from "./SubtitleEditor";
import { EditorToast, type EditorToastMessage, type EditorToastVariant } from "./EditorToast";
import { Timeline } from "./Timeline";
import { ShiftTimesDialog } from "./ShiftTimesDialog";
import { HotkeyHelpOverlay } from "./HotkeyHelpOverlay";
import { StyleManager } from "./StyleManager";
import {
  EDITOR_HOTKEYS,
  applyEditorHotkeyOverrides,
  formatActionShortcutTitle,
  type HotkeyDef,
} from "./hotkeys";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import {
  getSettings,
  pathExists,
  pickSaveAssFile,
  pickSaveSubtitleFile,
  pickSubtitleFile,
  saveAssText,
} from "../../services/tauri";
import { serializeAss } from "@/lib/ass";
import { resolveAssDocumentForSave } from "../../utils/assDocument";
import {
  hasOverlappingCues,
  serializeSrt,
} from "../../utils/subtitleExport";
import type { ActiveSubtitleKind } from "../../types";
import {
  DEFAULT_EDITOR_PANE_LAYOUT,
  EDITOR_LEFT_PANE_MIN_PX,
  EDITOR_LIST_PANE_MIN_PX,
  EDITOR_PANE_SEPARATOR_SIZE_PX,
  EDITOR_RIGHT_PANE_MIN_PX,
  EDITOR_SUBTITLE_PANE_MIN_PX,
  constrainPanePercent,
  readEditorPaneLayout,
  writeEditorPaneLayout,
  type EditorPaneLayout,
} from "./editorPaneLayout";

type EditorPaneBoundary = "vertical" | "horizontal";

interface EditorPaneDrag {
  boundary: EditorPaneBoundary;
  pointerId: number;
}

export function EditorView() {
  const session = useProjectStore((s) => s.session);
  const activeSubtitlePath = useProjectStore((s) => s.activeSubtitlePath);
  const activeSubtitleKind = useProjectStore((s) => s.activeSubtitleKind);
  const cueCount = useProjectStore((s) => s.cues.length);
  const documentEpoch = useProjectStore((s) => s.documentEpoch);
  const isDirty = useProjectStore((s) => s.isDirty);
  // Subscribe to stack lengths so undo/redo buttons re-render.
  const pastLen = useProjectStore((s) => s.history.past.length);
  const futureLen = useProjectStore((s) => s.history.future.length);
  const undo = useProjectStore((s) => s.undo);
  const redo = useProjectStore((s) => s.redo);
  const markSaved = useProjectStore((s) => s.markSaved);
  const captureSaveSnapshot = useProjectStore((s) => s.captureSaveSnapshot);
  const setAssMetadata = useProjectStore((s) => s.setAssMetadata);
  const setActiveSubtitle = useProjectStore((s) => s.setActiveSubtitle);
  const acceptTextSession = useProjectStore((s) => s.acceptTextSession);
  const setStep = useUiStore((s) => s.setStep);
  const toggleStyleManager = useUiStore((s) => s.toggleStyleManager);
  const fps = usePlaybackStore((s) => s.fps);

  const [helpOpen, setHelpOpen] = useState(false);
  const [editorHotkeys, setEditorHotkeys] = useState<readonly HotkeyDef[]>(
    EDITOR_HOTKEYS,
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [pendingSrtExport, setPendingSrtExport] = useState<{
    path: string;
    overlap: boolean;
  } | null>(null);
  const [toast, setToast] = useState<EditorToastMessage | null>(null);
  const [subtitleFileExists, setSubtitleFileExists] = useState(false);
  const [hasPendingTimeDraft, setHasPendingTimeDraft] = useState(false);
  const [shiftSelectionIds, setShiftSelectionIds] = useState<string[] | null>(null);
  const toastIdRef = useRef(0);
  const editorRef = useRef<SubtitleEditorHistoryHandle>(null);
  const findPanelRef = useRef<SubtitleFindPanelHandle>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const paneDragRef = useRef<EditorPaneDrag | null>(null);
  const [preferredPaneLayout, setPreferredPaneLayout] =
    useState<EditorPaneLayout>(() => readEditorPaneLayout());
  const preferredPaneLayoutRef = useRef(preferredPaneLayout);
  const [draggingBoundary, setDraggingBoundary] =
    useState<EditorPaneBoundary | null>(null);

  const currentSubtitlePath =
    activeSubtitlePath ??
    (activeSubtitleKind === "translated"
      ? null
      : session?.transcribedAssPath ?? null);
  const needsSaveTarget = activeSubtitleKind === "translated" && !activeSubtitlePath;

  const applyPreferredPaneLayout = useCallback((layout: EditorPaneLayout) => {
    preferredPaneLayoutRef.current = layout;
    setPreferredPaneLayout(layout);
  }, []);

  const notify = (variant: EditorToastVariant, text: string) => {
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, variant, text });
  };

  const saveStatus = saving
    ? { label: "保存中…", className: "border-border text-muted-foreground" }
    : saveError
      ? { label: "保存失败", className: "border-destructive/50 text-destructive" }
      : needsSaveTarget
        ? { label: "待保存", className: "border-warning/50 text-warning" }
        : isDirty
          ? { label: "未保存", className: "border-warning/50 text-warning" }
          : { label: "已保存", className: "border-success/50 text-success" };

  useEffect(() => {
    let cancelled = false;
    getSettings()
      .then((settings) => {
        if (!cancelled) {
          setEditorHotkeys(applyEditorHotkeyOverrides(settings.editorHotkeys));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!currentSubtitlePath) {
      setSubtitleFileExists(false);
      return;
    }

    let cancelled = false;
    pathExists(currentSubtitlePath)
      .then((exists) => {
        if (!cancelled) setSubtitleFileExists(exists);
      })
      .catch(() => {
        if (!cancelled) setSubtitleFileExists(false);
      });

    return () => {
      cancelled = true;
    };
  }, [currentSubtitlePath]);

  // 仅在新文档首次进入编辑页时选中第一条并 seek；切页返回同一文档时保留位置与选中
  useEffect(() => {
    const { cues } = useProjectStore.getState();
    if (useEditorViewStore.getState().initializedDocumentEpoch !== documentEpoch) {
      useEditorViewStore.setState({ initializedDocumentEpoch: documentEpoch });
      if (cues.length > 0) {
        selectCueAndSeek(cues[0]);
      } else {
        usePlaybackStore.getState().clearCueSelection();
      }
      return;
    }

    const pb = usePlaybackStore.getState();
    const validIds = new Set(cues.map((cue) => cue.id));
    pb.setSelectedCueIds(pb.selectedCueIds.filter((id) => validIds.has(id)));
  }, [documentEpoch]);

  // Accept text session/group whenever the active cue changes or EditorView unmounts.
  useEffect(() => {
    let prev = usePlaybackStore.getState().selectedCueId;
    const unsubscribe = usePlaybackStore.subscribe((state) => {
      if (state.selectedCueId !== prev) {
        prev = state.selectedCueId;
        acceptTextSession();
      }
    });
    return () => {
      unsubscribe();
      acceptTextSession();
    };
  }, [acceptTextSession]);

  const commitPendingTimeDraft = useCallback(() => {
    editorRef.current?.commitPendingTimeDraft();
  }, []);

  const runUndo = useCallback(() => {
    commitPendingTimeDraft();
    undo();
    editorRef.current?.syncTimeInputsFromStore();
  }, [commitPendingTimeDraft, undo]);

  const runRedo = useCallback(() => {
    if (hasPendingTimeDraft) return;
    redo();
  }, [hasPendingTimeDraft, redo]);

  const canUndo = pastLen > 0 || hasPendingTimeDraft;
  const canRedo = futureLen > 0 && !hasPendingTimeDraft;

  const handleShiftTimes = (deltaMs: number, target: CueTimeShiftTarget) => {
    const selectedIds = shiftSelectionIds;
    if (!selectedIds) return;
    commitPendingTimeDraft();
    const live = useProjectStore.getState();
    live.replaceCues(shiftCueTimes(live.cues, selectedIds, deltaMs, target));
    setShiftSelectionIds(null);
  };

  const handleSave = async () => {
    if (saving || !session) return;

    setSaving(true);
    setSaveError(null);

    try {
      let savePath = activeSubtitlePath;
      const saveKind: ActiveSubtitleKind = activeSubtitleKind ?? "transcribed";
      // Path selection first — cancel leaves drafts untouched.
      if (!savePath) {
        if (saveKind === "translated") {
          savePath = await pickSaveAssFile(session.translatedAssPath);
          if (!savePath) return;
        } else {
          savePath = session.transcribedAssPath;
        }
      }

      // After a path exists: flush time draft, resolve metadata, capture snapshot.
      editorRef.current?.commitPendingTimeDraft();
      const live = useProjectStore.getState();
      const doc = resolveAssDocumentForSave(
        live.cues,
        live.assScriptInfo,
        live.assStyles,
        { title: "Hikaru Sub" },
      );
      setAssMetadata(doc.scriptInfo, doc.styles);
      const snap = captureSaveSnapshot();
      const assText = serializeAss(
        {
          scriptInfo: snap.scriptInfo ?? doc.scriptInfo,
          styles: snap.styles.length > 0 ? snap.styles : doc.styles,
          cues: snap.cues,
        },
        { preserveOrder: true },
      );

      await saveAssText(savePath, assText);
      setActiveSubtitle(saveKind, savePath);
      setSubtitleFileExists(true);
      markSaved(snap.token);
      setSaveError(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSaveError(message);
      notify("error", `保存失败：${message}`);
    } finally {
      setSaving(false);
    }
  };

  // 导出副本到 ASS/SRT，不改变当前文档的保存状态。
  const writeAssExport = async (path: string) => {
    const live = useProjectStore.getState();
    const doc = resolveAssDocumentForSave(
      live.cues,
      live.assScriptInfo,
      live.assStyles,
      { title: "Hikaru Sub" },
    );
    await saveAssText(path, serializeAss(doc, { preserveOrder: true }));
  };

  const writeSrtExport = async (path: string) => {
    await saveAssText(path, serializeSrt(useProjectStore.getState().cues));
  };

  const handleExport = async () => {
    if (exporting || saving || !session) return;

    setExporting(true);
    try {
      // 先提交未落盘的时间草稿，再导出内存中的最新文档。
      editorRef.current?.commitPendingTimeDraft();
      const target = await pickSaveSubtitleFile(
        currentSubtitlePath ?? session.translatedAssPath,
      );
      if (!target) return;

      if (target.format === "srt") {
        setPendingSrtExport({
          path: target.path,
          overlap: hasOverlappingCues(useProjectStore.getState().cues),
        });
        return;
      }

      await writeAssExport(target.path);
      notify("success", "已导出 ASS 字幕");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      notify("error", `导出失败：${message}`);
    } finally {
      setExporting(false);
    }
  };

  const handleSrtExportConfirm = async (value: string) => {
    const pending = pendingSrtExport;
    setPendingSrtExport(null);
    if (value !== "confirm" || !pending) return;

    setExporting(true);
    try {
      await writeSrtExport(pending.path);
      notify("success", "已导出 SRT 字幕");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      notify("error", `导出失败：${message}`);
    } finally {
      setExporting(false);
    }
  };

  const handleSelectSubtitleFile = async () => {
    if (!session) return;

    try {
      const subtitlePath = await pickSubtitleFile();
      if (!subtitlePath) return;
      const result = await importExternalSubtitle(
        session.videoPath,
        subtitlePath,
      );
      if (!result.ok) {
        if ("changed" in result) {
          notify("info", "当前字幕已发生变化，已取消载入字幕文件");
        } else if ("error" in result) {
          notify("error", `选择字幕文件失败：${result.error}`);
        }
        return;
      }
      setSubtitleFileExists(false);
      setSaveError(null);
      const { cues, documentEpoch: nextEpoch } = useProjectStore.getState();
      useEditorViewStore.setState({ initializedDocumentEpoch: nextEpoch });
      if (cues.length > 0) {
        selectCueAndSeek(cues[0]);
      }
      notify("info", "已载入字幕文件，首次保存时请选择保存位置");
    } catch (err) {
      notify("error", `选择字幕文件失败：${String(err)}`);
    }
  };

  const handleRevealSubtitleFile = async () => {
    if (!currentSubtitlePath) return;

    try {
      const exists = await pathExists(currentSubtitlePath);
      setSubtitleFileExists(exists);
      if (!exists) return;
      await revealItemInDir(currentSubtitlePath);
    } catch (err) {
      notify("error", `无法在文件夹中显示：${String(err)}`);
    }
  };

  const startPaneDrag = (
    boundary: EditorPaneBoundary,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    paneDragRef.current = { boundary, pointerId: event.pointerId };
    setDraggingBoundary(boundary);
  };

  const movePaneBoundary = (
    boundary: EditorPaneBoundary,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    const drag = paneDragRef.current;
    const workspace = workspaceRef.current;
    if (
      !drag ||
      drag.boundary !== boundary ||
      drag.pointerId !== event.pointerId ||
      !workspace
    ) {
      return;
    }

    const rect = workspace.getBoundingClientRect();
    const current = preferredPaneLayoutRef.current;
    if (boundary === "vertical") {
      const availableWidth = rect.width - EDITOR_PANE_SEPARATOR_SIZE_PX;
      if (availableWidth <= 0) return;
      const desiredPercent =
        ((event.clientX - rect.left - EDITOR_PANE_SEPARATOR_SIZE_PX / 2) /
          availableWidth) *
        100;
      applyPreferredPaneLayout({
        ...current,
        leftPercent: constrainPanePercent(
          desiredPercent,
          rect.width,
          EDITOR_LEFT_PANE_MIN_PX,
          EDITOR_RIGHT_PANE_MIN_PX,
        ),
      });
      return;
    }

    const availableHeight = rect.height - EDITOR_PANE_SEPARATOR_SIZE_PX;
    if (availableHeight <= 0) return;
    const desiredPercent =
      ((event.clientY - rect.top - EDITOR_PANE_SEPARATOR_SIZE_PX / 2) /
        availableHeight) *
      100;
    applyPreferredPaneLayout({
      ...current,
      listPercent: constrainPanePercent(
        desiredPercent,
        rect.height,
        EDITOR_LIST_PANE_MIN_PX,
        EDITOR_SUBTITLE_PANE_MIN_PX,
      ),
    });
  };

  const finishPaneDrag = (
    boundary: EditorPaneBoundary,
    event: ReactPointerEvent<HTMLDivElement>,
    persist: boolean,
  ) => {
    const drag = paneDragRef.current;
    if (
      !drag ||
      drag.boundary !== boundary ||
      drag.pointerId !== event.pointerId
    ) {
      return;
    }

    paneDragRef.current = null;
    setDraggingBoundary(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (persist) writeEditorPaneLayout(preferredPaneLayoutRef.current);
  };

  const resetPaneLayout = () => {
    const defaults = { ...DEFAULT_EDITOR_PANE_LAYOUT };
    applyPreferredPaneLayout(defaults);
    writeEditorPaneLayout(defaults);
  };

  useEditorHotkeys({
    onSave: handleSave,
    onToggleHelp: () => setHelpOpen((v) => !v),
    onUndo: runUndo,
    onRedo: runRedo,
    onOpenFind: () => findPanelRef.current?.openAndFocus(),
    onNotify: notify,
    hotkeys: editorHotkeys,
    enabled: !helpOpen && shiftSelectionIds === null,
  });

  if (!session) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center">
          <p className="text-muted-foreground">请先打开视频</p>
          <Button className="mt-4" onClick={() => setStep("import")}>
            前往导入
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {/* 顶部保存状态与编辑页工具条 */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-border bg-card px-3">
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-medium text-foreground">字幕编辑</h2>
          <span className="text-xs text-muted-foreground">{cueCount} 条字幕</span>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`rounded border px-2 py-1 text-xs ${saveStatus.className}`}
            title={saveError ? `保存失败：${saveError}` : undefined}
          >
            {saveStatus.label}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleSave}
            disabled={saving || !session}
            title={formatActionShortcutTitle("保存", "save", editorHotkeys)}
          >
            {saving ? "保存中…" : "保存"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleExport}
            disabled={saving || exporting || !session || cueCount === 0}
            title="将当前字幕导出为 ASS 或 SRT 副本"
          >
            {exporting ? "导出中…" : "导出字幕"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleSelectSubtitleFile}
            disabled={saving}
          >
            选择字幕文件
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleRevealSubtitleFile}
            disabled={!subtitleFileExists}
          >
            在文件夹中显示
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={toggleStyleManager}
          >
            样式管理
          </Button>
        </div>
      </div>

      {/* 主编辑区：左视频+时间轴 / 右列表+编辑器 */}
      <div
        ref={workspaceRef}
        className="grid min-h-0 flex-1 overflow-hidden bg-border"
        style={{
          gridTemplateColumns: `minmax(${EDITOR_LEFT_PANE_MIN_PX}px, ${preferredPaneLayout.leftPercent}fr) ${EDITOR_PANE_SEPARATOR_SIZE_PX}px minmax(${EDITOR_RIGHT_PANE_MIN_PX}px, ${100 - preferredPaneLayout.leftPercent}fr)`,
        }}
      >
        {/* 左侧：视频 + 时间轴 */}
        <div className="grid min-h-0 grid-rows-[minmax(0,1fr)_226px] gap-px overflow-hidden bg-border">
          <div className="min-h-0 overflow-hidden bg-muted">
            <VideoPlayer videoPath={session.videoPath} />
          </div>
          <div className="min-h-0 overflow-hidden bg-background">
            <Timeline onCommitPendingTimeDraft={commitPendingTimeDraft} />
          </div>
        </div>

        <div
          role="separator"
          aria-label="调整视频与字幕区域宽度，双击恢复默认布局"
          aria-orientation="vertical"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(preferredPaneLayout.leftPercent)}
          title="拖动调整宽度；双击恢复默认布局"
          onPointerDown={(event) => startPaneDrag("vertical", event)}
          onPointerMove={(event) => movePaneBoundary("vertical", event)}
          onPointerUp={(event) => finishPaneDrag("vertical", event, true)}
          onPointerCancel={(event) =>
            finishPaneDrag("vertical", event, false)
          }
          onLostPointerCapture={(event) =>
            finishPaneDrag("vertical", event, false)
          }
          onDoubleClick={resetPaneLayout}
          className={`group relative z-10 flex cursor-col-resize touch-none select-none justify-center bg-card transition-colors hover:bg-primary/15 ${draggingBoundary === "vertical" ? "bg-primary/15" : ""}`}
        >
          <span
            aria-hidden="true"
            className={`w-px transition-colors ${draggingBoundary === "vertical" ? "bg-primary" : "bg-border group-hover:bg-primary"}`}
          />
        </div>

        {/* 右侧：字幕列表 + 编辑面板 */}
        <div
          className="grid min-h-0 overflow-hidden"
          style={{
            gridTemplateRows: `minmax(${EDITOR_LIST_PANE_MIN_PX}px, ${preferredPaneLayout.listPercent}fr) ${EDITOR_PANE_SEPARATOR_SIZE_PX}px minmax(${EDITOR_SUBTITLE_PANE_MIN_PX}px, ${100 - preferredPaneLayout.listPercent}fr)`,
          }}
        >
          {/* 不设 overflow-hidden：查找/质检浮窗需越过下方编辑区绘制 */}
          <div className="min-h-0 bg-card">
            <div className="flex h-full flex-col">
              <div className="shrink-0 border-b border-border px-3 py-2">
                <h3 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  字幕列表 ({cueCount})
                </h3>
              </div>
              <SubtitleFindPanel ref={findPanelRef} onNotify={notify} />
              <div className="min-h-0 flex-1 overflow-hidden">
                <SubtitleList
                  onNotify={notify}
                  onCommitPendingTimeDraft={commitPendingTimeDraft}
                  onRequestShiftTimes={setShiftSelectionIds}
                />
              </div>
            </div>
          </div>

          <div
            role="separator"
            aria-label="调整字幕列表与字幕编辑区域高度，双击恢复默认布局"
            aria-orientation="horizontal"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(preferredPaneLayout.listPercent)}
            title="拖动调整高度；双击恢复默认布局"
            onPointerDown={(event) => startPaneDrag("horizontal", event)}
            onPointerMove={(event) => movePaneBoundary("horizontal", event)}
            onPointerUp={(event) => finishPaneDrag("horizontal", event, true)}
            onPointerCancel={(event) =>
              finishPaneDrag("horizontal", event, false)
            }
            onLostPointerCapture={(event) =>
              finishPaneDrag("horizontal", event, false)
            }
            onDoubleClick={resetPaneLayout}
            className={`group relative z-10 flex cursor-row-resize touch-none select-none items-center bg-card transition-colors hover:bg-primary/15 ${draggingBoundary === "horizontal" ? "bg-primary/15" : ""}`}
          >
            <span
              aria-hidden="true"
              className={`h-px w-full transition-colors ${draggingBoundary === "horizontal" ? "bg-primary" : "bg-border group-hover:bg-primary"}`}
            />
          </div>

          <div className="flex min-h-0 flex-col overflow-hidden bg-card">
            <SubtitleEditor
              ref={editorRef}
              onNotify={notify}
              onPendingTimeDraftChange={setHasPendingTimeDraft}
              hotkeys={editorHotkeys}
            />
          </div>
        </div>
      </div>

      {/* 播放控制栏 */}
      <PlaybackControls
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={runUndo}
        onRedo={runRedo}
        hotkeys={editorHotkeys}
      />

      <ShiftTimesDialog
        open={shiftSelectionIds !== null}
        selectedCount={shiftSelectionIds?.length ?? 0}
        fps={fps}
        onOpenChange={(open) => {
          if (!open) setShiftSelectionIds(null);
        }}
        onConfirm={handleShiftTimes}
      />

      {/* 编辑页局部反馈 */}
      <EditorToast message={toast} onClose={() => setToast(null)} />

      <StyleManager />

      {/* SRT 导出信息丢失提示 */}
      <ConfirmDialog
        open={pendingSrtExport !== null}
        title="导出 SRT 字幕"
        description={`导出为 SRT 仅保留起止时间与纯文本，Layer、样式、ASS 行内标签等信息将丢失。${
          pendingSrtExport?.overlap
            ? "检测到多条字幕时间段重叠（可能来自 Separate Lines 文档），导出的 SRT 将包含同时间段的重叠条目。"
            : ""
        }`}
        options={[
          { label: "取消", value: "cancel" },
          { label: "继续导出", value: "confirm", variant: "primary" },
        ]}
        onSelect={handleSrtExportConfirm}
        escValue="cancel"
      />

      {/* 键位速查浮层（? 呼出） */}
      <HotkeyHelpOverlay
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        hotkeys={editorHotkeys}
      />
    </div>
  );
}
