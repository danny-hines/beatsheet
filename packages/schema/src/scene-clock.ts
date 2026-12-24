import { cleanWord, type Timeline } from "./resolve.ts";

/** A spoken word and a beat of the music as a scene knows them: in seconds from the start of its own shot (negative before it). */
export type SceneWord = { w: string; s: number; e: number; line: string };
export type SceneBeat = { t: number; bar: boolean };

/** The narration's words and the music's beats, timed from `start`. A scene draws from these, and its `events` export gets the same ones. */
export function sceneClock(tl: Pick<Timeline, "lines" | "beats">, start: number): { words: SceneWord[]; beats: SceneBeat[] } {
  return {
    words: tl.lines.flatMap((l) => l.words.map((w) => ({ w: w.w, s: w.s - start, e: w.e - start, line: l.id }))),
    beats: tl.beats.map((b) => ({ t: b.t - start, bar: b.bar })),
  };
}

/** When a spoken word starts, from the shot's start: its nth occurrence in the shot, else anywhere. */
export function wordTime(words: SceneWord[], word: string, nth = 0, duration = Infinity): number | undefined {
  const target = cleanWord(word);
  const within = words.filter((w) => cleanWord(w.w) === target && w.s >= -0.05 && w.s < duration);
  const any = words.filter((w) => cleanWord(w.w) === target);
  return (within[nth] ?? any[nth])?.s;
}

/** What a coded scene's `events(props, duration, ctx)` export is told, besides its props and how long it plays. */
export type SceneEventContext = {
  fps: number;
  width: number;
  height: number;
  /** When the shot starts in the cut, in seconds. */
  start: number;
  words: SceneWord[];
  beats: SceneBeat[];
  /** When a spoken word starts, as `useScene().word` gives it. */
  word: (word: string, nth?: number) => number | undefined;
};
