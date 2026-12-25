/**
 * Finding the first beat of the bar, on songs made here so the answer is known. In four-on-the-floor music the kick is
 * the same on every beat, so these are built to have the low end point at the wrong one.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { analyzeMusic } from "../src/music.ts";

/** The analysis runs with uv and librosa. Where they aren't already here, this doesn't download them. */
const ready = (() => {
  try {
    execFileSync("uv", ["run", "--offline", "--quiet", "--with", "librosa", "--with", "numpy", "python", "-I", "-c", ""], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const dir = mkdtempSync(join(tmpdir(), "beatsheet-music-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const RATE = 22050;
const BEAT = 0.5; // 120 BPM
/** Am, F, C, G, all above the low end, so only the kick is down there. */
const CHORDS = [
  [440, 523.25, 659.26],
  [349.23, 440, 523.25],
  [523.25, 659.26, 783.99],
  [392, 493.88, 587.33],
];

/** An empty song, as quiet as a recording gets, and the instruments to play on it. */
function song(seconds: number) {
  const out = new Float32Array(Math.round(seconds * RATE));
  const add = (at: number, length: number, wave: (t: number) => number) => {
    const from = Math.round(at * RATE);
    for (let i = Math.max(0, from); i < Math.min(out.length, from + length * RATE); i++) out[i]! += wave((i - from) / RATE);
  };
  let seed = 1;
  const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
  out.forEach((_, i) => (out[i] = noise() * 0.004));
  return {
    kick: (at: number, gain: number) => add(at, 0.25, (t) => gain * Math.exp(-t * 18) * Math.sin(2 * Math.PI * (50 * t + 2 * (1 - Math.exp(-t * 40))))),
    clap: (at: number, gain: number) => add(at, 0.12, (t) => gain * Math.exp(-t * 45) * noise()),
    chord: (at: number, notes: number[], gain: number) =>
      add(at, BEAT, (t) => gain * Math.min(1, t * 200) * Math.exp(-t * 3) * notes.reduce((sum, f) => sum + Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(4 * Math.PI * f * t), 0)),
    save(name: string) {
      const wav = Buffer.alloc(44 + out.length * 2);
      wav.write("RIFF", 0);
      wav.writeUInt32LE(36 + out.length * 2, 4);
      wav.write("WAVEfmt ", 8);
      wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(RATE, 24);
      wav.writeUInt32LE(RATE * 2, 28);
      wav.writeUInt16LE(2, 32);
      wav.writeUInt16LE(16, 34);
      wav.write("data", 36);
      wav.writeUInt32LE(out.length * 2, 40);
      out.forEach((v, i) => wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
      const file = join(dir, name);
      writeFileSync(file, wav);
      return file;
    },
  };
}

/** How far a time is from the nearest bar line, in seconds. */
const offBar = (t: number, downbeat: number, bar = 4 * BEAT) => Math.abs(((((t - downbeat + bar / 2) % bar) + bar) % bar) - bar / 2);

describe.skipIf(!ready)("the first beat of the bar", { timeout: 120_000 }, () => {
  it.concurrent("is where the chords change and the drop lands, not where the kick is a little stronger", async () => {
    // The file opens on beat 3, so its first sound isn't the answer either. The kick comes in after 8 bars.
    const downbeat = 0.1 + 2 * BEAT;
    const s = song(downbeat + 24 * 4 * BEAT);
    for (let b = -2; b < 96; b++) {
      const at = downbeat + b * BEAT;
      s.chord(at, CHORDS[(Math.floor(b / 4) + 4) % 4]!, b < 32 ? 0.04 : 0.07);
      if (b >= 32) s.kick(at, (b + 4) % 4 === 2 ? 0.6 : 0.45);
    }
    const a = await analyzeMusic(s.save("drop.wav"));
    expect(a.grid.bpm).toBeCloseTo(120, 0);
    expect(Math.abs(a.grid.downbeat - downbeat)).toBeLessThan(BEAT / 10);
    const drop = a.sections.find((x) => x.label === "Drop");
    expect(Math.abs(drop!.start - (downbeat + 16))).toBeLessThan(BEAT / 10);
  });

  it.concurrent("isn't pulled half a beat late by claps between the beats", async () => {
    const downbeat = 0.05;
    const s = song(downbeat + 16 * 4 * BEAT);
    for (let b = 0; b < 64; b++) {
      s.chord(downbeat + b * BEAT, CHORDS[Math.floor(b / 4) % 4]!, 0.05);
      s.kick(downbeat + b * BEAT, 0.5);
      s.clap(downbeat + (b + 0.5) * BEAT, 0.12);
    }
    const a = await analyzeMusic(s.save("claps.wav"));
    expect(a.grid.bpm).toBeCloseTo(120, 0);
    expect(offBar(a.grid.downbeat, downbeat)).toBeLessThan(BEAT / 10);
  });
});
