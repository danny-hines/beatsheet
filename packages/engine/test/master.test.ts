import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { master } from "../src/render.ts";

const dir = mkdtempSync(join(tmpdir(), "beatsheet-master-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Mean level in dB of a stretch of a file. */
const level = (file: string, from: number, seconds: number) => {
  const b = execFileSync("ffmpeg", ["-v", "error", "-ss", String(from), "-t", String(seconds), "-i", file, "-ac", "1", "-f", "f32le", "-"], { maxBuffer: 1 << 28 });
  const x = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~3)));
  return 10 * Math.log10(x.reduce((s, v) => s + v * v, 0) / x.length);
};
const make = (name: string, expr: string) => {
  const file = join(dir, name);
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `aevalsrc='${expr}':s=48000:d=12`, "-c:a", "pcm_s24le", file]);
  return file;
};

describe("mastering", () => {
  it("holds one gain through a groove that follows a sparse opening, and keeps peaks under the ceiling", async () => {
    // Single clicks for four seconds, then a steady groove with a kick. loudnorm drifts by 1 dB across that groove.
    const file = make("sparse.wav", "if(lt(t,4),0.12*sin(2*PI*1200*t)*exp(-60*mod(t,1)),0.05*sin(2*PI*220*t)+0.6*sin(2*PI*70*t)*exp(-18*mod(t,0.5)))");
    const at = [4.5, 7.5, 10.5];
    const before = at.map((t) => level(file, t, 1));
    const m = await master(file, "wav");
    const gains = at.map((t, i) => level(file, t, 1) - before[i]!);
    expect(gains[0]).toBeGreaterThan(3);
    expect(Math.max(...gains) - Math.min(...gains)).toBeLessThan(0.3);
    expect(m!.peak).toBeLessThanOrEqual(-1);
  });

  it("brings an ordinary mix to -14 LUFS and leaves silence alone", async () => {
    const m = await master(make("even.wav", "0.05*sin(2*PI*440*t)"), "wav");
    expect(m!.lufs).toBeCloseTo(-14, 0);
    expect(await master(make("silent.wav", "0"), "wav")).toBeUndefined();
  });
});
