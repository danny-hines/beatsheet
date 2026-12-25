"""Beat grid and sections for a music file, printed as JSON.

Estimate the tempo, refine tempo and phase by a grid search over onset strength, find the beat the bars start on, then
measure loudness per bar. A strong low end doesn't settle the bar line by itself, since every beat of four-on-the-floor
music has the same kick, so chord changes and parts coming in count as much (`bar_line`). Sections come from the
loudness: 4-bar phrases grouped into low, mid and high energy, then labelled.

Usage: uv run --with librosa --with numpy python analyze_music.py <file>
"""
import json
import sys

import librosa
import numpy as np

HOP = 128
SR = 22050


def fold_score(onset, period_frames, phases=128):
    """Best mean onset strength over a grid of this period, and the phase (in frames) it occurs at."""
    n = int(len(onset) // period_frames)
    if n < 8:
        return 0.0, 0.0
    best, best_off = -1.0, 0.0
    for off in np.linspace(0, period_frames, phases, endpoint=False):
        idx = (off + np.arange(n) * period_frames).astype(int)
        score = onset[idx].mean()
        if score > best:
            best, best_off = score, off
    return float(best), float(best_off)


def hits(onset, times, fps):
    """The strongest onset close to each time."""
    at = (times * fps).astype(int)
    return np.array([onset[max(0, i - 3):i + 6].max(initial=0) for i in at])


def spans(total, start, end, fps):
    """Mean of each row between each start and end (seconds). `total` is the rows' running sum, from a leading 0."""
    n = total.shape[1] - 1
    a = np.clip(np.round(start * fps).astype(int), 0, n - 1)
    b = np.clip(np.round(end * fps).astype(int), a + 1, n)
    return (total[:, b] - total[:, a]) / (b - a)


def running(rows):
    return np.concatenate([np.zeros((len(rows), 1)), np.cumsum(rows, axis=1)], axis=1)


def clues(y, sr, onset):
    """What `bar_line` listens to, worked out once: low hits, chords, and how loud the low, middle and top are."""
    spec = np.abs(librosa.stft(y, n_fft=2048, hop_length=HOP))
    low = librosa.onset.onset_strength(S=librosa.amplitude_to_db(spec[:30]), sr=sr, hop_length=HOP)
    chroma = librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=HOP * 2, bins_per_octave=36, norm=None)
    size = np.linalg.norm(chroma, axis=0)
    mel = librosa.feature.melspectrogram(y=y, sr=sr, n_mels=40, hop_length=HOP * 2)
    floor = 1e-4 * np.percentile(mel.sum(axis=0), 95) + 1e-12
    bands = np.array([10 * np.log10(mel[a:b].sum(axis=0) + floor) for a, b in ((0, 5), (5, 20), (20, 40))])
    return {
        "onset": onset,
        "low": low,
        "chords": running(chroma / (size + 0.02 * size.max() + 1e-9)),
        "bands": running(bands),
        "dur": len(y) / sr,
    }


def bar_line(c, first, per, fps):
    """How well each beat position (of 4, counted from `first`) works as the first of the bar: three shares, added up.

    - Low hits: how strong they are on that beat. Nearly equal in four-on-the-floor music, so then it says little.
    - Chords: how much the harmony changes there. Each 4 bars has one vote, so a loud intro can't outvote the rest.
      Where hardly anything changes (drums alone), it counts for less.
    - Parts coming in, the low end above all: a beat much louder than the bar before it. Only the biggest near it counts.
    """
    beats = np.arange(first, c["dur"] - per, per)
    n = len(beats)
    if n < 8:
        return np.zeros(4)
    pos = np.arange(n) % 4
    low = hits(c["low"], beats, fps)
    low = np.array([low[pos == k].mean() for k in range(4)])
    score = low / (low.sum() + 1e-9)

    before, after = spans(c["chords"], beats - per, beats, fps / 2), spans(c["chords"], beats, beats + per, fps / 2)
    a, b = np.linalg.norm(before, axis=0), np.linalg.norm(after, axis=0)
    change = np.maximum(0, 1 - (before * after).sum(axis=0) / (a * b + 1e-9)) * np.minimum(a, b)
    change[beats < 0.9 * per] = 0
    votes = []
    for i in range(0, n - 7, 16):
        bars = change[i:i + 16]
        m = bars[:len(bars) // 4 * 4].reshape(-1, 4).mean(axis=0)
        votes.append(m / (m.sum() + 1e-9) * m.max() / (m.max() + 0.03))
    score += np.mean(votes, axis=0)

    louder = spans(c["bands"], beats, beats + per, fps / 2) - spans(c["bands"], beats - 4 * per, beats, fps / 2)
    louder = np.array([0.6, 0.2, 0.2]) @ np.maximum(0, louder)
    louder[(beats < 3.8 * per) | (beats > c["dur"] - 2 * per)] = 0
    entries = np.zeros(4)
    for i in range(n):
        if louder[i] == louder[max(0, i - 3):i + 4].max():
            entries[i % 4] += min(louder[i], 20) ** 2
    return score + entries / (entries.sum() + 50)


def opening(c, first, per, fps):
    """A small push for the beat the song's first strong sound is on, since most songs start on a downbeat."""
    push = np.zeros(4)
    loud = c["onset"] > 0.3 * np.percentile(hits(c["onset"], np.arange(first, c["dur"], per), fps), 90)
    beat = (np.argmax(loud) / fps - first) / per
    if loud.any() and abs(beat - round(beat)) < 0.15:
        push[round(beat) % 4] = 0.15
    return push


def grid(y, sr):
    """Tempo, first beat and downbeats. Searches the whole 70-180 BPM range, then refines around the winner."""
    dur = len(y) / sr
    onset = librosa.onset.onset_strength(y=y, sr=sr, hop_length=HOP)
    fps = sr / HOP
    # Coarse: every tempo in range, best phase each. A mild prior toward ~115 BPM breaks near-ties between
    # related tempos (half, double, 4/3) in favour of the one a montage would cut to.
    coarse = []
    for bpm in np.arange(70, 180, 0.25):
        score, _ = fold_score(onset, fps * 60 / bpm, phases=48)
        coarse.append((score * (1 - 0.12 * abs(np.log2(bpm / 115))), bpm))
    _, bpm0 = max(coarse)
    best = None
    for bpm in np.arange(bpm0 - 0.4, bpm0 + 0.4, 0.005):
        score, off = fold_score(onset, fps * 60 / bpm, phases=96)
        if best is None or score > best[0]:
            best = (score, bpm, off)
    _, bpm, off = best
    per = 60 / bpm
    first = (off / fps) % per
    # The strongest onsets can be the claps or strums between the beats. Move half a beat only when the bars clearly
    # fit better there and there's still something to hear on the beat.
    c = clues(y, sr, onset)
    score = bar_line(c, first, per, fps) + opening(c, first, per, fps)
    other = (first + per / 2) % per
    if hits(onset, np.arange(other, dur, per), fps).mean() > 0.5 * hits(onset, np.arange(first, dur, per), fps).mean():
        moved = bar_line(c, other, per, fps) + opening(c, other, per, fps)
        if moved.max() > score.max() + 0.2:
            first, score = other, moved
    beats = np.arange(first, dur, per)
    return float(bpm), float(first), beats[int(np.argmax(score))::4], dur


def sections(y, sr, downbeats, dur, per_bar):
    """Sections from loudness per bar: boundaries where the next 4 bars are clearly louder or quieter than the last 4."""
    rms = librosa.feature.rms(y=y, hop_length=512)[0]
    energy = []
    for d in downbeats:
        a, b = int(d * sr / 512), int((d + per_bar) * sr / 512)
        seg = rms[a:max(b, a + 1)]
        energy.append(float(20 * np.log10(seg.mean() + 1e-9)) if len(seg) else -90.0)
    e = np.array(energy)
    n = len(e)
    novelty = np.zeros(n)
    for b in range(2, n - 1):
        novelty[b] = e[b:b + 4].mean() - e[max(0, b - 4):b].mean()
    cands = sorted((b for b in range(2, n - 1) if abs(novelty[b]) >= 3), key=lambda b: -abs(novelty[b]))
    bounds = []
    for b in cands:
        if all(abs(b - x) >= 4 for x in bounds):
            bounds.append(b)
    edges = [0] + sorted(bounds) + [n]
    segs = [(edges[i], edges[i + 1], float(e[edges[i]:edges[i + 1]].mean())) for i in range(len(edges) - 1)]
    top, bottom = max(m for *_, m in segs), min(m for *_, m in segs)
    span = top - bottom

    def level(m):
        if span < 4:
            return "mid"
        if m >= top - min(3, span * 0.3):
            return "high"
        if m <= bottom + min(3, span * 0.3):
            return "low"
        return "mid"

    runs = []
    for a, b, m in segs:
        lv = level(m)
        if runs and runs[-1]["level"] == lv:
            runs[-1]["end_bar"] = b
        else:
            runs.append({"level": lv, "start_bar": a, "end_bar": b})
    counts = {}
    out = []
    for k, run in enumerate(runs):
        nxt = runs[k + 1]["level"] if k + 1 < len(runs) else None
        if run["level"] == "high":
            label = "Drop"
        elif k == 0:
            label = "Intro"
        elif k == len(runs) - 1:
            label = "Outro"
        elif nxt == "high":
            label = "Build"
        elif run["level"] == "low":
            label = "Break"
        else:
            label = "Verse"
        counts[label] = counts.get(label, 0) + 1
        c = counts[label]
        start = 0.0 if k == 0 else float(downbeats[run["start_bar"]])
        out.append({
            "id": label.lower() if c == 1 else f"{label.lower()}{c}",
            "label": label if c == 1 else f"{label} {c}",
            "start": round(start, 4),
            "level": run["level"],
            "bars": run["end_bar"] - run["start_bar"],
        })
    for k, s in enumerate(out):
        s["end"] = out[k + 1]["start"] if k + 1 < len(out) else round(dur, 3)
    return out, energy


def main():
    path = sys.argv[1]
    y, sr = librosa.load(path, sr=SR, mono=True)
    bpm, first, downbeats, dur = grid(y, sr)
    per_bar = 4 * 60 / bpm
    secs, energy = sections(y, sr, downbeats, dur, per_bar)
    print(json.dumps({
        "bpm": round(bpm, 3),
        "downbeat": round(float(downbeats[0]), 4),
        "beatsPerBar": 4,
        "duration": round(dur, 3),
        "sections": secs,
        "barEnergy": [round(e, 1) for e in energy],
    }))


if __name__ == "__main__":
    main()
