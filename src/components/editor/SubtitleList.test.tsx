// @vitest-environment jsdom
import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultStyles, formatAssTime } from "@/lib/ass";
import { useEditorViewStore } from "../../stores/editorViewStore";
import { usePlaybackStore } from "../../stores/playbackStore";
import { useProjectStore } from "../../stores/projectStore";
import type { SubtitleCue } from "../../types";
import { SubtitleList } from "./SubtitleList";
import {
  SubtitleEditor,
  type SubtitleEditorHistoryHandle,
} from "./SubtitleEditor";

vi.mock("../../hooks/usePreviewFontNames", () => ({
  usePreviewFontNames: () => ["Arial"],
}));

// formatAssTime 包一层 spy 作 Row 渲染计数探针：每次行渲染恰好调用 2 次（开始/结束列）
vi.mock("@/lib/ass", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ass")>();
  return {
    ...actual,
    formatAssTime: vi.fn(actual.formatAssTime),
  };
});

const cues: SubtitleCue[] = [
  {
    id: "a",
    startMs: 0,
    endMs: 1000,
    primaryText: "A text",
    style: "Primary",
    layer: 0,
  },
  {
    id: "b",
    startMs: 2000,
    endMs: 3000,
    primaryText: "B text",
    style: "Primary",
    layer: 0,
  },
];

function resetSelection(ids: string[]) {
  useEditorViewStore.setState({ ...useEditorViewStore.getInitialState() });
  useProjectStore.setState({
    ...useProjectStore.getInitialState(),
    cues,
    assStyles: createDefaultStyles(),
  });
  usePlaybackStore.setState({
    ...usePlaybackStore.getInitialState(),
    selectedCueIds: ids,
    selectedCueId: ids[ids.length - 1] ?? null,
    durationMs: 10000,
  });
}

function rowFor(text: string): HTMLElement {
  const cell = screen.getByText(text);
  if (!cell.parentElement) throw new Error("subtitle row missing");
  return cell.parentElement;
}

describe("SubtitleList", () => {
  beforeEach(() => {
    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    resetSelection(["a"]);
  });
  afterEach(cleanup);

  it("re-renders only the edited row unless the visible columns change", () => {
    render(<SubtitleList />);
    vi.mocked(formatAssTime).mockClear();
    act(() => useProjectStore.getState().updateCue("a", { primaryText: "edited" }));
    expect(screen.getByText("edited")).toBeTruthy();
    expect(formatAssTime).toHaveBeenCalledTimes(2);
    act(() => useProjectStore.getState().updateCue("b", { layer: 1 }));
    expect(screen.getByText("Layer")).toBeTruthy();
    expect(formatAssTime).toHaveBeenCalledTimes(6);
  });

  it("windows long lists, restores a distant viewport and selects across unmounted rows", () => {
    const rows = Array.from({ length: 10000 }, (_, i) => ({
      ...cues[0], id: `c${i}`, primaryText: `row ${i}`, layer: i === 9999 ? 1 : 0,
    }));
    useProjectStore.setState({ cues: rows });
    usePlaybackStore.getState().setSelectedCueId("c0");
    const view = render(<SubtitleList />);
    const list = view.container.firstElementChild as HTMLElement;
    Object.defineProperty(list, "clientHeight", { value: 280 });
    expect(screen.getByText("Layer")).toBeTruthy();
    expect(list.querySelectorAll("[data-cue-id]").length).toBeLessThan(40);
    fireEvent.click(rowFor("row 0"));
    fireEvent.scroll(list, { target: { scrollTop: 28000 } });
    expect(screen.queryByText("row 0")).toBeNull();
    expect(rowFor("row 1000").firstElementChild?.textContent).toBe("1001");
    view.unmount();
    render(<SubtitleList />);
    fireEvent.click(rowFor("row 1000"), { shiftKey: true });
    expect(usePlaybackStore.getState().selectedCueIds).toHaveLength(1001);
    act(() => usePlaybackStore.getState().setSelectedCueId("c9999"));
    expect(rowFor("row 9999").firstElementChild?.textContent).toBe("10000");
    expect(screen.queryByText("row 1000")).toBeNull();
  });

  it("keeps the cue under the playhead highlighted while paused", () => {
    // 行高亮改由 activeCueIds（activeCueTracker 维护）驱动，不再按帧读 currentTimeMs
    usePlaybackStore.setState({
      currentTimeMs: 2500,
      isPlaying: false,
      activeCueIds: ["b"],
    });

    render(<SubtitleList />);

    expect(rowFor("B text").className).toContain("ring-success/35");
  });

  it("re-renders only boundary-affected rows when activeCueIds changes", () => {
    render(<SubtitleList />);
    vi.mocked(formatAssTime).mockClear();

    act(() => {
      usePlaybackStore.getState().setActiveCueIds(["b"]);
    });

    // memo Row 探针：每行渲染恰好调用 formatAssTime 2 次（开始/结束列）。
    // 仅进入边界的 b 行重渲染；a 行（选中态未变）必须 bail out。
    expect(vi.mocked(formatAssTime).mock.calls).toHaveLength(2);
    expect(rowFor("B text").className).toContain("ring-success/35");
    expect(rowFor("A text").className).not.toContain("ring-success/35");

    // 离开边界：仅 b 行重渲染回退高亮
    vi.mocked(formatAssTime).mockClear();
    act(() => {
      usePlaybackStore.getState().setActiveCueIds([]);
    });
    expect(vi.mocked(formatAssTime).mock.calls).toHaveLength(2);
    expect(rowFor("B text").className).not.toContain("ring-success/35");
  });

  it("flushes the old active draft before right-click selects an unselected row", async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    const onRequestShiftTimes = vi.fn((ids: string[]) => {
      order.push(`request:${ids.join(",")}`);
    });
    const onCommitPendingTimeDraft = vi.fn(() => {
      order.push(`commit:${usePlaybackStore.getState().selectedCueId}`);
    });
    render(
      <SubtitleList
        onCommitPendingTimeDraft={onCommitPendingTimeDraft}
        onRequestShiftTimes={onRequestShiftTimes}
      />,
    );

    fireEvent.contextMenu(rowFor("B text"), { clientX: 10, clientY: 10 });
    expect(order).toEqual(["commit:a"]);
    expect(usePlaybackStore.getState().selectedCueIds).toEqual(["b"]);

    await user.click(screen.getByRole("menuitem", { name: "平移时间轴" }));
    expect(onRequestShiftTimes).toHaveBeenCalledWith(["b"]);
    expect(order).toEqual(["commit:a", "request:b"]);
  });

  it("right-click selection changes preserve in-flight segment playback", () => {
    const segment = { cueId: "a", stopMs: 1000 };
    usePlaybackStore.setState({ segmentPlayback: segment });
    render(<SubtitleList />);

    fireEvent.contextMenu(rowFor("A text"), { clientX: 10, clientY: 10 });
    expect(usePlaybackStore.getState().segmentPlayback).toEqual(segment);

    usePlaybackStore.getState().setSegmentPlayback(segment);
    fireEvent.contextMenu(rowFor("B text"), { clientX: 10, clientY: 10 });
    expect(usePlaybackStore.getState().selectedCueId).toBe("b");
    expect(usePlaybackStore.getState().segmentPlayback).toEqual(segment);
  });

  it("commits the old row's visible time draft before switching rows", async () => {
    const user = userEvent.setup();
    const editorRef = createRef<SubtitleEditorHistoryHandle>();
    const onRequestShiftTimes = vi.fn();
    render(
      <>
        <SubtitleEditor ref={editorRef} />
        <SubtitleList
          onCommitPendingTimeDraft={() =>
            editorRef.current?.commitPendingTimeDraft()
          }
          onRequestShiftTimes={onRequestShiftTimes}
        />
      </>,
    );

    const startInput = document.querySelector<HTMLInputElement>(
      'input[data-history-command="true"]',
    );
    if (!startInput) throw new Error("start time input missing");
    fireEvent.change(startInput, {
      target: { value: "0:00:00.50", selectionStart: 10 },
    });

    fireEvent.contextMenu(rowFor("B text"), { clientX: 10, clientY: 10 });
    expect(useProjectStore.getState().cues[0].startMs).toBe(500);
    expect(useProjectStore.getState().history.past).toHaveLength(1);

    await user.click(screen.getByRole("menuitem", { name: "平移时间轴" }));
    expect(onRequestShiftTimes).toHaveBeenCalledWith(["b"]);
    expect(useProjectStore.getState().history.past).toHaveLength(1);
  });

  it("gates split availability on the strict open interval at menu-open time", () => {
    // splitCueAtTime 要求分割点严格位于 (startMs, endMs)：播放头恰在行首/行尾时
    // 菜单必须禁用（闭区间 activeCueIds 在行首/行尾仍命中，会「可点但必失败」）
    const splitItem = () =>
      screen.getByRole("menuitem", {
        name: "在当前帧后分割行",
      });

    usePlaybackStore.setState({ currentTimeMs: 2000, activeCueIds: ["b"] });
    render(<SubtitleList />);

    fireEvent.contextMenu(rowFor("B text"), { clientX: 10, clientY: 10 });
    expect(splitItem().getAttribute("aria-disabled")).toBe("true");

    // 严格内部：可用
    act(() => {
      usePlaybackStore.setState({ currentTimeMs: 2500 });
    });
    fireEvent.contextMenu(rowFor("B text"), { clientX: 10, clientY: 10 });
    expect(splitItem().getAttribute("aria-disabled")).toBeNull();

    // 行尾时刻：同样禁用
    act(() => {
      usePlaybackStore.setState({ currentTimeMs: 3000 });
    });
    fireEvent.contextMenu(rowFor("B text"), { clientX: 10, clientY: 10 });
    expect(splitItem().getAttribute("aria-disabled")).toBe("true");
  });

  it("splits the row when the menu was opened strictly inside it", async () => {
    const user = userEvent.setup();
    usePlaybackStore.setState({ currentTimeMs: 2500, activeCueIds: ["b"] });
    render(<SubtitleList />);

    fireEvent.contextMenu(rowFor("B text"), { clientX: 10, clientY: 10 });
    await user.click(screen.getByRole("menuitem", { name: "在当前帧后分割行" }));

    const nextCues = useProjectStore.getState().cues;
    expect(nextCues).toHaveLength(3);
    expect(nextCues[1]).toMatchObject({ startMs: 2000, endMs: 2500 });
    expect(nextCues[2]).toMatchObject({ startMs: 2500, endMs: 3000 });
  });

  it("splits at the menu-open playhead even if time moves on before clicking", async () => {
    // 菜单挂起期间播放继续：按钮状态与分割点都必须用打开时刻的快照，
    // 否则「打开时可用 → 播放越过行尾 → 点击必失败」
    const user = userEvent.setup();
    usePlaybackStore.setState({ currentTimeMs: 2500, activeCueIds: ["b"] });
    render(<SubtitleList />);

    fireEvent.contextMenu(rowFor("B text"), { clientX: 10, clientY: 10 });
    act(() => {
      usePlaybackStore.setState({ currentTimeMs: 3200, activeCueIds: [] });
    });
    await user.click(screen.getByRole("menuitem", { name: "在当前帧后分割行" }));

    const nextCues = useProjectStore.getState().cues;
    expect(nextCues).toHaveLength(3);
    expect(nextCues[1]).toMatchObject({ startMs: 2000, endMs: 2500 });
    expect(nextCues[2]).toMatchObject({ startMs: 2500, endMs: 3000 });
  });

  it("keeps the full selection snapshot when right-clicking a selected row", async () => {
    const user = userEvent.setup();
    resetSelection(["a", "b"]);
    const onCommitPendingTimeDraft = vi.fn();
    const onRequestShiftTimes = vi.fn();
    render(
      <SubtitleList
        onCommitPendingTimeDraft={onCommitPendingTimeDraft}
        onRequestShiftTimes={onRequestShiftTimes}
      />,
    );

    fireEvent.contextMenu(rowFor("A text"), { clientX: 10, clientY: 10 });
    await user.click(screen.getByRole("menuitem", { name: "平移时间轴" }));

    expect(onCommitPendingTimeDraft).not.toHaveBeenCalled();
    expect(onRequestShiftTimes).toHaveBeenCalledWith(["a", "b"]);
    expect(usePlaybackStore.getState().selectedCueIds).toEqual(["a", "b"]);
  });

  it("persists and restores scrollTop across remount without auto-scrolling unchanged selection", () => {
    const scrollIntoViewMock = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoViewMock;
    const rectSpy = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        if (this.hasAttribute("data-cue-id")) {
          return {
            x: 0,
            y: 300,
            top: 300,
            bottom: 330,
            left: 0,
            right: 200,
            width: 200,
            height: 30,
            toJSON: () => ({}),
          };
        }
        return {
          x: 0,
          y: 0,
          top: 0,
          bottom: 100,
          left: 0,
          right: 200,
          width: 200,
          height: 100,
          toJSON: () => ({}),
        };
      });

    try {
      const first = render(<SubtitleList />);
      const scrollContainer = first.container.firstElementChild as HTMLElement;
      fireEvent.scroll(scrollContainer, { target: { scrollTop: 185 } });
      expect(useEditorViewStore.getState().listScrollTop).toBe(185);
      scrollIntoViewMock.mockClear();

      first.unmount();

      const second = render(<SubtitleList />);
      const remountedContainer = second.container
        .firstElementChild as HTMLElement;
      expect(remountedContainer.scrollTop).toBe(185);
      expect(scrollIntoViewMock).not.toHaveBeenCalled();

      act(() => {
        usePlaybackStore.getState().setSelectedCueId("b");
      });
      expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);
    } finally {
      rectSpy.mockRestore();
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it("preserves selectionAnchorId across remount for Shift+Click range selection", () => {
    const threeCues: SubtitleCue[] = [
      ...cues,
      {
        id: "c",
        startMs: 4000,
        endMs: 5000,
        primaryText: "C text",
        style: "Primary",
        layer: 0,
      },
    ];
    useProjectStore.setState({ cues: threeCues });

    const first = render(<SubtitleList />);
    fireEvent.click(rowFor("A text"));
    // Move active cue externally without clicking a row so selectionAnchorId ("a") diverges from selectedCueId ("c")
    act(() => {
      usePlaybackStore.getState().setSelectedCueId("c");
    });
    expect(useEditorViewStore.getState().selectionAnchorId).toBe("a");
    first.unmount();

    render(<SubtitleList />);
    fireEvent.click(rowFor("B text"), { shiftKey: true });
    expect(usePlaybackStore.getState().selectedCueIds).toEqual(["a", "b"]);
  });
});
