import { describe, expect, it } from "vitest";
import { sceneClock, wordTime } from "../src/index.ts";

const said = (id: string, start: number, words: string[]) => ({ id, text: words.join(" "), start, end: start + words.length, words: words.map((w, i) => ({ w, s: start + i, e: start + i + 0.8 })) });

describe("what a scene knows of the narration and the music", () => {
  const tl = { lines: [said("a", 1, ["Mark", "one."]), said("b", 5, ["One", "more", "turn"])], beats: [{ t: 0, bar: true }, { t: 4.5, bar: false }] };
  const clock = sceneClock(tl, 4);

  it("times words and beats from the shot's start, negative before it", () => {
    expect(clock.words.map((w) => [w.w, w.s, w.line])).toEqual([["Mark", -3, "a"], ["one.", -2, "a"], ["One", 1, "b"], ["more", 2, "b"], ["turn", 3, "b"]]);
    expect(clock.words[2]!.e).toBeCloseTo(1.8);
    expect(clock.beats).toEqual([{ t: -4, bar: true }, { t: 0.5, bar: false }]);
  });

  it("finds a word in the shot before looking outside it, whatever its case and punctuation", () => {
    expect(wordTime(clock.words, "ONE", 0, 3)).toBe(1);
    expect(wordTime(clock.words, "mark", 0, 3)).toBe(-3);
    expect(wordTime(clock.words, "nothing")).toBeUndefined();
  });
});
