// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { useProjectStore } from "../../stores/projectStore";
import { usePlaybackStore } from "../../stores/playbackStore";
import { useEditorViewStore } from "../../stores/editorViewStore";
import { collectMatches } from "../../utils/subtitleSearch";
import { SubtitleFindPanel } from "./SubtitleFindPanel";

vi.mock("../../utils/subtitleSearch", { spy: true });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useProjectStore.setState(useProjectStore.getInitialState());
  usePlaybackStore.setState(usePlaybackStore.getInitialState());
  useEditorViewStore.setState(useEditorViewStore.getInitialState());
});

it("updates the collapsed badge immediately and searches current text on reopen", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const user = userEvent.setup();
  const row = { id: "a", primaryText: "", style: "Default", layer: 0, startMs: 0, endMs: 1000 };
  useProjectStore.setState({ cues: [row] });
  render(<SubtitleFindPanel />);
  const toggle = () => screen.getByRole("button", { name: /查找 \/ 质检/ });
  expect(toggle().textContent).toContain("· 1");
  expect(collectMatches).not.toHaveBeenCalled();
  await user.click(toggle());
  fireEvent.change(screen.getByLabelText("查找内容"), { target: { value: "test" } });
  expect(screen.getByText(/命中 0 处/)).toBeTruthy();
  await user.click(toggle());
  vi.mocked(collectMatches).mockClear();
  act(() => useProjectStore.getState().updateCue("a", { primaryText: "test" }));
  expect(toggle().textContent).not.toContain("·");
  expect(collectMatches).not.toHaveBeenCalled();
  act(() => usePlaybackStore.setState({ durationMs: 500 }));
  expect(toggle().textContent).toContain("· 1");
  await user.click(toggle());
  expect(screen.getByText(/命中 1 处/)).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "质检 (1)" }));
  expect(screen.getByText(/#1 超出视频时长/)).toBeTruthy();
});
