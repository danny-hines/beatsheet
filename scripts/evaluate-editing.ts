// Read-only regression fixtures for montage selection. No media files, services or keys required.
// Run with npm run evaluate:editing. This measures logged action coverage and timing, not artistic preference.
import { readFileSync } from "node:fs";
import { autoAssemble, checkCut, cutView, parseFile, resolveTimeline, type Project } from "../packages/schema/src/index.ts";

const parsed = parseFile(JSON.parse(readFileSync(new URL("../examples/lisbon-montage/project.json", import.meta.url), "utf8")));
if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
const lisbon = cutView(parsed.file, "main");

// A single long recording with its only action near the end. Centre sampling used to miss it entirely.
const catchClip: Project = {
  ...lisbon,
  brief: { goal: "Land the catch on the drop" },
  spec: { targetLength: 8 },
  assets: [
    { id: "recording", path: "recording.mp4", kind: "video", duration: 60, moments: [{ id: "catch", label: "Catch", t: 58, score: 1 }] },
    {
      id: "beat", path: "beat.wav", kind: "music", duration: 20, grid: { bpm: 120, downbeat: 0, beatsPerBar: 4 },
      sections: [{ id: "build", label: "Build", start: 0, level: "mid" }, { id: "drop", label: "Drop", start: 8, level: "high" }],
    },
  ],
  music: { cues: [{ asset: "beat", id: "music" }] },
  shots: [],
  notes: [],
};

function measure(input: Project, strategy: "chronological" | "highlights", hero: string) {
  const { project } = autoAssemble(input, { strategy });
  const tl = resolveTimeline(project);
  const fps = project.formats[0]!.fps;
  const drop = tl.sections.find((s) => s.id === "drop")!.start;
  const best = new Map(input.assets.flatMap((a) => {
    const moment = a.moments?.toSorted((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
    return a.kind === "video" && a.rating !== -1 && moment ? [[a.id, moment] as const] : [];
  }));
  const visible = new Set<string>();
  const synced = new Set<string>();
  const ranges = new Map<string, { from: number; to: number }[]>();
  let dropError = Infinity;
  let issues = tl.diagnostics.length + checkCut(project).length;
  let replays = 0;
  // Measure the resolved source frames independently of the assembler's own summary and intent.
  for (const r of tl.shots) {
    const c = project.shots.find((s) => s.id === r.id)!.content;
    if (c.kind !== "clip") continue;
    const a = project.assets.find((a) => a.id === c.asset)!;
    if (a.rating === -1) issues++;
    if (a.kind !== "video") continue;
    const from = r.sourceIn ?? 0;
    const to = from + (r.end - r.start) * (c.speed ?? 1);
    if (!(from >= 0 && to > from && to <= a.duration! + 1e-6)) issues++;
    const used = ranges.get(a.id) ?? [];
    if (used.some((x) => Math.min(x.to, to) - Math.max(x.from, from) > 1 / fps)) replays++;
    used.push({ from, to });
    ranges.set(a.id, used);
    const moment = best.get(a.id);
    if (moment && moment.t >= from && moment.t < to) {
      const at = r.start + (moment.t - from) / (c.speed ?? 1);
      visible.add(a.id);
      if (tl.beats.some((b) => Math.abs(at - b.t) * fps <= 0.5)) synced.add(a.id);
      if (a.id === hero) dropError = Math.min(dropError, Math.abs(at - drop) * fps);
    }
  }
  return { total: best.size, visible: visible.size, synced: synced.size, dropError, issues, replays };
}

console.log("Top logged action per clip · actual beat within half a frame · drop error in frames");
for (const [name, input, hero] of [["Lisbon", lisbon, "cliff-jump"], ["Late catch", catchClip, "recording"]] as const) {
  for (const strategy of ["chronological", "highlights"] as const) {
    const { total, visible, synced, dropError, issues, replays } = measure(input, strategy, hero);
    const error = Number.isFinite(dropError) ? dropError.toFixed(3) : "absent";
    console.log(`${name} · ${strategy} · ${visible}/${total} visible · ${synced}/${total} on beat · drop error ${error} · ${issues} issues · ${replays} overlapping uses`);
    if (issues || replays || (strategy === "highlights" && (dropError > 0.5 || synced < total))) process.exitCode = 1;
  }
}
