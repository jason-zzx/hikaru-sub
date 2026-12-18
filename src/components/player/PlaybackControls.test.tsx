// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePlaybackStore } from "../../stores/playbackStore";
import {
  EDITOR_HOTKEYS,
  formatActionShortcutTitle,
} from "../editor/hotkeys";

const mocks = vi.hoisted(() => ({
  playSelectedCueSegment: vi.fn(),
}));

vi.mock("../../services/playbackActions", () => ({
  playSelectedCueSegment: mocks.playSelectedCueSegment,
  toggleCueLoop: vi.fn(),
}));

import { PlaybackControls } from "./PlaybackControls";

const PLAY_SEGMENT_TITLE = formatActionShortcutTitle(
  "播放当前行",
  "play-segment",
  EDITOR_HOTKEYS,
);

afterEach(cleanup);

beforeEach(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  mocks.playSelectedCueSegment.mockReset();
  usePlaybackStore.setState({
    ...usePlaybackStore.getInitialState(),
    durationMs: 60000,
  });
});

describe("PlaybackControls 用户意图 seek", () => {
  it("进度条与 ±5s 按目标时间发起 seek", () => {
    usePlaybackStore.setState({ currentTimeMs: 1234 });
    render(<PlaybackControls />);

    const slider = screen.getByRole("slider", { name: "播放进度" });
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(usePlaybackStore.getState().seekRequest?.ms).toBe(1235);

    fireEvent.click(screen.getByTitle("前进 5 秒"));
    expect(usePlaybackStore.getState().seekRequest?.ms).toBe(6235);

    fireEvent.click(screen.getByTitle("后退 5 秒"));
    expect(usePlaybackStore.getState().seekRequest?.ms).toBe(1235);
  });
});

describe("PlaybackControls 播放当前行按钮", () => {
  it("暂停时仍显示循环选中状态", () => {
    usePlaybackStore.setState({
      selectedCueId: "a",
      segmentPlayback: { cueId: "a", loopStartMs: 0, stopMs: 1000 },
    });
    render(<PlaybackControls />);
    expect(screen.getByRole("button", { name: /停止循环/, pressed: true })).toBeTruthy();
  });

  it("渲染按钮并带 R 快捷键 tooltip", () => {
    usePlaybackStore.setState({ selectedCueId: "a", selectedCueIds: ["a"] });
    render(<PlaybackControls />);
    const button = screen.getByTitle(PLAY_SEGMENT_TITLE);
    expect(button).toBeTruthy();
    expect(button.querySelector("svg")).toBeTruthy();
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it("无选中行时禁用且点击不触发", () => {
    render(<PlaybackControls />);
    const button = screen.getByTitle(PLAY_SEGMENT_TITLE) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(mocks.playSelectedCueSegment).not.toHaveBeenCalled();
  });

  it("点击调用 playSelectedCueSegment", () => {
    usePlaybackStore.setState({ selectedCueId: "a", selectedCueIds: ["a"] });
    render(<PlaybackControls />);
    fireEvent.click(screen.getByTitle(PLAY_SEGMENT_TITLE));
    expect(mocks.playSelectedCueSegment).toHaveBeenCalledOnce();
  });
});
