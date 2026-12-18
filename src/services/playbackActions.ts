import { usePlaybackStore } from "../stores/playbackStore";
import { useProjectStore } from "../stores/projectStore";

function startSegment(loop: boolean) {
  const pb = usePlaybackStore.getState();
  const cue = useProjectStore.getState().cues.find((c) => c.id === pb.selectedCueId);
  if (!cue || cue.endMs <= cue.startMs) return;
  if (pb.durationMs > 0 && cue.startMs >= pb.durationMs) return;
  pb.requestSeek(cue.startMs);
  pb.setSegmentPlayback({
    cueId: cue.id,
    stopMs: cue.endMs,
    ...(loop && { loopStartMs: cue.startMs }),
  });
  pb.setPlaying(true);
}

export function playSelectedCueSegment() {
  startSegment(usePlaybackStore.getState().segmentPlayback?.loopStartMs !== undefined);
}

export function toggleCueLoop() {
  if (usePlaybackStore.getState().segmentPlayback?.loopStartMs !== undefined) {
    usePlaybackStore.setState({ segmentPlayback: null, isPlaying: false });
  } else {
    startSegment(true);
  }
}
