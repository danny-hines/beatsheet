"""Synthesizes beatsheet's built-in sound effects into packages/engine/sfx/*.wav (48 kHz stereo, 16-bit).

All made from oscillators and noise here, so they're original and free to use anywhere. Run it again to remake them:

    uv run --with numpy python packages/engine/py/make_sfx.py
"""

import json
import sys
import wave
from pathlib import Path

import numpy as np

SR = 48000
rng = np.random.default_rng(7)
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent / "sfx"
MARKERS: dict[str, dict[str, float]] = {}
SECONDS: dict[str, float] = {}


def t(seconds):
    return np.arange(int(SR * seconds)) / SR


def noise(seconds):
    return rng.uniform(-1, 1, int(SR * seconds))


def lowpass(x, cutoff):
    """One-pole low-pass; `cutoff` may be an array (Hz per sample) for a sweep."""
    cutoff = np.broadcast_to(np.asarray(cutoff, dtype=float), x.shape)
    a = np.exp(-2 * np.pi * cutoff / SR)
    y = np.empty_like(x)
    acc = 0.0
    for i in range(len(x)):
        acc = (1 - a[i]) * x[i] + a[i] * acc
        y[i] = acc
    return y


def lowpass3(x, cutoff):
    """Three poles: a steep slope, so noise above the cutoff really goes (airy, not hissy)."""
    return lowpass(lowpass(lowpass(x, cutoff), cutoff), cutoff)


def highpass(x, cutoff):
    return x - lowpass(x, cutoff)


def env(n, attack, release, curve=3.0):
    """Rises over `attack` seconds, then falls away over `release`."""
    a = int(SR * attack)
    e = np.ones(n)
    if a > 0:
        e[:a] = np.linspace(0, 1, a) ** 2
    r = np.linspace(1, 0, max(1, n - a)) ** curve
    e[a:] = r[: n - a]
    return e


def sweep_sine(seconds, f0, f1, shape=1.0):
    tt = t(seconds)
    k = (tt / seconds) ** shape
    freq = f0 + (f1 - f0) * k
    return np.sin(2 * np.pi * np.cumsum(freq) / SR)


def envelope_markers(mono):
    """10ms moving-average amplitude envelope markers (onset > 8%, peak argmax, tail > 5%), in seconds."""
    win = max(1, int(SR * 0.010))
    abs_x = np.abs(mono)
    csum = np.concatenate([[0.0], np.cumsum(abs_x)])
    env_sig = (csum[win:] - csum[:-win]) / win
    mx = float(np.max(env_sig)) if len(env_sig) else 0.0
    if mx <= 1e-9:
        dur = round(len(mono) / SR, 4)
        return {"onset": 0.0, "peak": 0.0, "tailEnd": dur}
    peak_i = int(np.argmax(env_sig))
    onset_idx = np.flatnonzero(env_sig >= mx * 0.08)
    tail_idx = np.flatnonzero(env_sig >= mx * 0.05)
    onset = int(onset_idx[0]) if len(onset_idx) else 0
    tail = int(tail_idx[-1]) + win if len(tail_idx) else len(mono)
    return {
        "onset": round(onset / SR, 4),
        "peak": round((peak_i + win * 0.5) / SR, 4),
        "tailEnd": round(min(len(mono), tail) / SR, 4),
    }


def stereoize(x, haas_samples=12, stereo_r=None):
    """Turns a mono signal into subtly widened stereo (12-sample Haas shift or explicit right channel)."""
    left = np.asarray(x, dtype=float)
    if stereo_r is not None:
        right = np.asarray(stereo_r, dtype=float)
    elif haas_samples > 0 and len(left) > haas_samples:
        right = np.concatenate([np.zeros(haas_samples), left[:-haas_samples]])
    else:
        right = left.copy()
    return np.stack([left, right], axis=1)


def save(name, x, peak_db=-3.0, loopable=False, haas=12):
    arr = np.asarray(x, dtype=float)
    if arr.ndim == 1:
        st = stereoize(arr, haas_samples=haas)
    else:
        st = arr
    if not loopable:
        fade = min(len(st), int(SR * 0.004))
        st[-fade:, :] *= np.linspace(1, 0, fade)[:, None]
    peak = float(np.max(np.abs(st))) + 1e-9
    st = st / peak * 10 ** (peak_db / 20)
    OUT.mkdir(parents=True, exist_ok=True)
    interleaved = np.clip(st * 32767, -32768, 32767).astype(np.int16)
    with wave.open(str(OUT / f"{name}.wav"), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(interleaved.tobytes())
    mono = 0.5 * (st[:, 0] + st[:, 1])
    dur = round(len(st) / SR, 3)
    SECONDS[name] = dur
    MARKERS[name] = envelope_markers(mono)
    print(f"{name}: {dur:.3f}s markers={MARKERS[name]}")


def whoosh(seconds, lo, hi, peak=0.55):
    n = noise(seconds)
    k = t(seconds) / seconds
    # The filter opens as it passes, then closes: air rushing by.
    cutoff = lo + (hi - lo) * np.sin(np.pi * np.clip(k / (2 * peak), 0, 0.5) + np.pi * np.clip((k - peak) / (2 * (1 - peak)), 0, 0.5))
    body = lowpass3(n, cutoff) - 0.5 * lowpass3(n, cutoff * 0.2)
    shape = np.where(k < peak, (k / peak) ** 2, ((1 - k) / (1 - peak)) ** 1.6)
    return body * shape


def pop(f0, f1, seconds=0.12):
    tone = sweep_sine(seconds, f0, f1, 0.4)
    click = lowpass(highpass(noise(seconds), 1500), 5000) * env(int(SR * seconds), 0, 0.006, 2) * 0.08
    return (tone * env(len(tone), 0.002, seconds, 4) + click)


def tick():
    s = 0.035
    return np.sin(2 * np.pi * 3200 * t(s)) * env(int(SR * s), 0.0005, s, 6) + highpass(noise(s), 4000) * env(int(SR * s), 0, s, 9) * 0.5


def click():
    a = highpass(noise(0.012), 1500) * env(int(SR * 0.012), 0, 0.012, 3)
    gap = np.zeros(int(SR * 0.018))
    b = highpass(noise(0.01), 2500) * env(int(SR * 0.01), 0, 0.01, 3) * 0.7
    return np.concatenate([a, gap, b, np.zeros(int(SR * 0.02))])


def typing(seconds=1.1):
    out = np.zeros(int(SR * seconds))
    at = 0.02
    while at < seconds - 0.06:
        k = tick() * rng.uniform(0.5, 1.0)
        k = lowpass(k, rng.uniform(2500, 7000))
        i = int(SR * at)
        out[i : i + len(k)] += k[: len(out) - i]
        at += rng.uniform(0.05, 0.12)
    return out


def impact(seconds=0.7, f0=90, f1=42, grit=0.35):
    thump = sweep_sine(seconds, f0, f1, 0.3) * env(int(SR * seconds), 0.002, seconds, 3.5)
    crack = lowpass3(noise(seconds), 1400) * env(int(SR * seconds), 0, 0.08, 4) * grit
    x = thump + crack
    return np.tanh(x * 2.2)


def boom():
    sub = sweep_sine(1.4, 70, 34, 0.35) * env(int(SR * 1.4), 0.004, 1.4, 2.6)
    tail = lowpass(noise(1.4), np.linspace(1200, 200, int(SR * 1.4))) * env(int(SR * 1.4), 0.01, 1.4, 2.2) * 0.45
    return np.tanh((sub + tail) * 2.0)


def riser(seconds=1.6):
    k = t(seconds) / seconds
    air = lowpass3(noise(seconds), 300 + 6000 * k**2) * k**2
    tone = sweep_sine(seconds, 180, 1400, 2.0) * k**3 * 0.35
    return air + tone


def shimmer(seconds=1.3):
    out = np.zeros(int(SR * seconds))
    tt = t(seconds)
    for f in [2093, 2637, 3136, 3951, 4699, 5274]:
        out += np.sin(2 * np.pi * f * tt + rng.uniform(0, 6.28)) * (0.6 + 0.4 * np.sin(2 * np.pi * rng.uniform(5, 9) * tt))
    return out * env(len(out), 0.01, seconds, 2.4)


def glitch(seconds=0.35):
    out = np.zeros(int(SR * seconds))
    i = 0
    while i < len(out):
        n = int(SR * rng.uniform(0.012, 0.04))
        kind = rng.integers(0, 3)
        tt = np.arange(n) / SR
        if kind == 0:
            seg = np.sign(np.sin(2 * np.pi * rng.uniform(200, 2500) * tt))
        elif kind == 1:
            seg = noise(n / SR)
        else:
            seg = np.round(np.sin(2 * np.pi * rng.uniform(60, 400) * tt) * 4) / 4
        out[i : i + n] = seg[: len(out) - i] * rng.uniform(0.4, 1.0)
        i += n
    return out * env(len(out), 0.002, seconds, 1.2)


def shutter():
    first = lowpass(highpass(noise(0.025), 2500), 9000) * env(int(SR * 0.025), 0, 0.025, 2)
    whir = lowpass(noise(0.05), 1200) * env(int(SR * 0.05), 0.005, 0.05, 1.5) * 0.35
    second = lowpass(highpass(noise(0.03), 1800), 7000) * env(int(SR * 0.03), 0, 0.03, 2) * 0.9
    return np.concatenate([first, whir, second, np.zeros(int(SR * 0.08))])


def bell(freq, seconds):
    tt = t(seconds)
    x = np.sin(2 * np.pi * freq * tt) + 0.35 * np.sin(2 * np.pi * freq * 2.76 * tt) + 0.15 * np.sin(2 * np.pi * freq * 5.4 * tt)
    return x * env(len(x), 0.003, seconds, 3)


def success():
    a = bell(1318.5, 0.5)
    b = bell(1975.5, 0.8)
    out = np.zeros(int(SR * 0.95))
    out[: len(a)] += a
    j = int(SR * 0.12)
    out[j : j + len(b)] += b[: len(out) - j]
    return out


def sub_hit(seconds=0.55):
    """Warm, muted low-end hit for shape morphs and tasteful reveals (no harsh transient)."""
    tt = t(seconds)
    sub = sweep_sine(seconds, 98, 44, 0.35) * env(len(tt), 0.006, seconds, 3.0)
    body = lowpass3(noise(seconds), 320) * env(len(tt), 0.004, 0.14, 3.5) * 0.25
    return np.tanh((sub + body) * 1.4)


def ui_pop_soft(seconds=0.11):
    """Rounded, low-click tactile UI pop for cards, pills and toggles."""
    tt = t(seconds)
    body = sweep_sine(seconds, 520, 210, 0.55) * env(len(tt), 0.004, seconds, 4.5)
    air = lowpass(highpass(noise(seconds), 900), 2600) * env(len(tt), 0.002, 0.018, 3.0) * 0.05
    return body + air


def marimba_click(seconds=0.14):
    """Woody resonant click suited for pitch-ratcheted card/step reveals."""
    tt = t(seconds)
    f = 680.0
    wood = (
        np.sin(2 * np.pi * f * tt)
        + 0.32 * np.sin(2 * np.pi * (f * 3.98) * tt) * env(len(tt), 0.001, 0.045, 5.0)
    ) * env(len(tt), 0.0015, seconds, 4.8)
    tap = lowpass(highpass(noise(seconds), 1200), 3800) * env(len(tt), 0.0008, 0.012, 4.0) * 0.12
    return wood + tap


def suction(seconds=0.24):
    """Magnetic pull-in / shape-morph reverse snap."""
    tt = t(seconds)
    k = tt / seconds
    tone = sweep_sine(seconds, 170, 760, 2.2) * (k**2.4) * (1 - np.clip((k - 0.86) / 0.14, 0, 1) ** 2)
    air = lowpass3(noise(seconds), 400 + 2600 * k**2) * (k**2.0) * (1 - np.clip((k - 0.9) / 0.1, 0, 1)) * 0.35
    return tone + air


def seamless_loop(left, right, xfade_s=0.35):
    """Crossfades tail into head for clickless looping ambient beds."""
    xf = min(len(left) // 4, int(SR * xfade_s))
    w = np.linspace(0.0, 1.0, xf)
    def fold(ch):
        head = ch[:xf]
        tail = ch[-xf:]
        body = ch[xf:-xf]
        # Equal-power crossfade
        seam = head * np.sin(0.5 * np.pi * w) + tail * np.cos(0.5 * np.pi * w)
        return np.concatenate([seam, body])
    return np.stack([fold(left), fold(right)], axis=1)


def air_bed(seconds=4.0):
    """Loopable subtle filtered stereo studio air / motion room tone."""
    extra = seconds + 0.35
    l = highpass(lowpass3(noise(extra), 1150), 140)
    r = highpass(lowpass3(noise(extra), 1250), 140)
    return seamless_loop(l, r, 0.35)


def pad_warm(seconds=4.0):
    """Loopable warm low-mid harmonic bed (subtle tonal floor under SaaS motion)."""
    tt = np.arange(int(SR * seconds)) / SR
    # Integer cycles over `seconds` so loop boundary is phase-exact!
    freqs = [130.75, 196.25, 261.5, 329.75]  # C3, G3, C4, E4 rounded to 0.25 Hz grid
    l = np.zeros_like(tt)
    r = np.zeros_like(tt)
    for idx, f in enumerate(freqs):
        w = 0.35 / (idx + 1)
        mod_l = 1.0 + 0.08 * np.sin(2 * np.pi * 0.25 * tt + idx)
        mod_r = 1.0 + 0.08 * np.cos(2 * np.pi * 0.25 * tt + idx * 1.3)
        l += np.sin(2 * np.pi * f * tt + idx * 0.4) * w * mod_l
        r += np.sin(2 * np.pi * f * tt + idx * 0.4 + 0.35) * w * mod_r
    return np.stack([l, r], axis=1)


save("whoosh", whoosh(0.7, 300, 5200))
save("whoosh-short", whoosh(0.32, 500, 6500, 0.5))
save("swish", highpass(whoosh(0.22, 2500, 9000, 0.4), 1500))
save("pop", pop(950, 320))
save("pop-high", pop(1500, 700, 0.09))
save("pop-low", pop(520, 170, 0.16))
save("tick", tick(), -6)
save("click", click(), -4)
save("typing", typing(), -6)
save("impact", impact())
save("boom", boom())
save("riser", riser())
save("shimmer", shimmer(), -6)
save("glitch", glitch(), -5)
save("shutter", shutter())
save("success", success(), -4)
save("ding", bell(1760, 1.1), -5)
save("sub-hit", sub_hit(), -3)
save("ui-pop-soft", ui_pop_soft(), -4)
save("marimba-click", marimba_click(), -4)
save("suction", suction(), -4)
save("air-bed", air_bed(), -16, loopable=True)
save("pad-warm", pad_warm(), -14, loopable=True)

print("JSON_SECONDS:", json.dumps(SECONDS))
print("JSON_MARKERS:", json.dumps(MARKERS))
