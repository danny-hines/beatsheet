import type { FormatTimingDiff, Project, TimingChange } from "@beatsheet/schema";
import { BeatsheetVideo, metadataFor, type VideoProps } from "@beatsheet/video";
import { Thumbnail } from "@remotion/player";
import { useMemo, useState } from "react";
import { useProject, useStore } from "../store";

/** Compare at the same instant. Between the old and new boundary is where the frames tend to differ. */
function comparisonTime(row: TimingChange, fps: number) {
  const edge = row.kind === "resized" ? "end" : "start";
  const a = row.before?.[edge];
  const b = row.after?.[edge];
  // For a one-frame move, rounding up would already show the new shot in both versions.
  return a != null && b != null ? Math.floor((Math.round(a * fps) + Math.round(b * fps)) / 2) / fps : b ?? a ?? 0;
}

export function TimingFrames({ before, format, row }: { before: Project; format: FormatTimingDiff; row: TimingChange }) {
  const current = useProject();
  const duration = Math.max(format.beforeDuration ?? 0, format.afterDuration ?? 0);
  const fps = current.formats.find((f) => f.id === format.id)?.fps ?? before.formats.find((f) => f.id === format.id)!.fps;
  const [time, setTime] = useState(() => Math.max(0, Math.min(duration, comparisonTime(row, fps))));
  return (
    <div className="timing-frames">
      <div>
        <Frame project={before} format={format.id} duration={format.beforeDuration} time={time} title="Before" />
        <Frame project={current} format={format.id} duration={format.afterDuration} time={time} title="Now" />
      </div>
      <label className="mono">
        {time.toFixed(3)}s
        <input type="range" aria-label="Compare at the same time" min={0} max={duration} step={1 / fps} value={time} onChange={(e) => setTime(e.target.valueAsNumber)} />
      </label>
      <span className="dim small">Both previews use the media and scene code available now. The snapshot preserves the earlier edit.</span>
    </div>
  );
}

function Frame({ project, format, time, title, duration }: { project: Project; format: string; time: number; title: string; duration: number | null }) {
  const id = useStore((s) => s.projectId);
  const codeVersion = useStore((s) => s.codeVersion);
  const said = useStore((s) => s.said);
  const inputProps = useMemo<VideoProps>(() => ({
    project, format, mediaBase: `/media/${id}`, quality: "proxy", codeVersion,
    words: Object.fromEntries(Object.entries(said).map(([key, value]) => [key, value.words])),
  }), [project, format, id, codeVersion, said]);
  const meta = useMemo(() => metadataFor(inputProps), [inputProps]);
  const message = !project.formats.some((f) => f.id === format) ? "No such format"
    : duration === null ? "Timing unavailable" : time >= duration ? "Cut ended" : null;
  return (
    <div>
      <strong>{title}</strong>
      <div className="timing-frame">
        {message ?? <Thumbnail
          component={BeatsheetVideo}
          inputProps={inputProps}
          durationInFrames={meta.durationInFrames}
          compositionWidth={meta.width}
          compositionHeight={meta.height}
          fps={meta.fps}
          frameToDisplay={Math.min(meta.durationInFrames - 1, Math.round(time * meta.fps))}
          style={{ width: "100%", height: "100%" }}
        />}
      </div>
    </div>
  );
}
