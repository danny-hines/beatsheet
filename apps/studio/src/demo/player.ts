import type { Sample } from "./sample.ts";

// At this instant, holding the diner changes just the wide frame. Holding the coast changes both.
export const SAMPLE_START = 4.2;

/** A small, silent player for the four bundled clips. Both outputs share the same clock.
 * The site ships just this player and the resolved cuts, without the studio or any API. */
export function mountSample(root: HTMLElement, edits: Sample, media: Record<string, string>) {
  root.innerHTML = `
    <div class="demo-header"><strong>Try an edit</strong><span>The surprise · Silent preview</span></div>
    <div class="demo-screens"></div>
    <div class="demo-transport">
      <button type="button" class="demo-play" aria-label="Play sample"></button>
      <output aria-live="off"></output>
      <input type="range" aria-label="Scrub both cuts" min="0" step="0.01">
    </div>
    <div class="demo-lanes"></div>
    <div class="demo-choices" role="group" aria-label="Sample edits"></div>
    <div class="demo-result" role="status"></div>`;
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const play = find<HTMLButtonElement>(".demo-play");
  const slider = find<HTMLInputElement>("input");
  const clock = find("output");
  const result = find(".demo-result");
  let edit = edits[0]!;
  const views = edit.formats.map((format) => {
    const screen = document.createElement("div");
    const lane = document.createElement("div");
    screen.innerHTML = `<span>${format.label}</span>`;
    const videos = format.shots.map(({ id, label }) => {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      video.src = media[id]!;
      video.setAttribute("aria-label", label);
      screen.append(video);
      return video;
    });
    find(".demo-screens").append(screen);
    find(".demo-lanes").append(lane);
    return { videos, screen, lane };
  });
  // Stay on the same instant when switching edits so an unchanged cut stays on the same frame.
  let time = SAMPLE_START;
  let playing = false;
  let frame = 0;
  let origin = 0;
  const seconds = (t: number) => t.toFixed(2) + "s";

  function show(t: number) {
    time = Math.min(t, Number(slider.max));
    slider.valueAsNumber = time;
    clock.textContent = seconds(time);
    root.style.setProperty("--head", 100 * time / Number(slider.max) + "%");
    views.forEach(({ videos, screen }, i) => {
      const { duration, shots } = edit.formats[i]!;
      screen.classList.toggle("ended", time >= duration);
      videos.forEach((video, j) => {
        const shot = shots[j]!;
        const visible = time >= shot.start && (time < shot.end || j === shots.length - 1);
        if (!visible) {
          if (!video.paused) video.pause();
          video.hidden = true;
          return;
        }
        const at = Math.min(time, shot.end - 1 / 24) - shot.start;
        const run = playing && time < duration;
        if (video.hidden || Math.abs(video.currentTime - at) > (run ? 0.12 : 0.001)) video.currentTime = at;
        video.hidden = false;
        if (run && video.paused) void video.play().catch(() => {});
        if (!run && !video.paused) video.pause();
      });
    });
  }

  function pause() {
    playing = false;
    cancelAnimationFrame(frame);
    play.setAttribute("aria-label", "Play sample");
    play.textContent = "▶";
    show(time);
  }

  function tick() {
    show((performance.now() - origin) / 1000);
    if (time >= Number(slider.max)) pause();
    else frame = requestAnimationFrame(tick);
  }

  play.onclick = () => {
    if (playing) return pause();
    playing = true;
    play.setAttribute("aria-label", "Pause sample");
    play.textContent = "Ⅱ";
    origin = performance.now() - (time >= Number(slider.max) ? 0 : time * 1000);
    tick();
  };
  slider.oninput = () => {
    time = slider.valueAsNumber;
    pause();
  };

  function choose(index: number) {
    edit = edits[index]!;
    const duration = Math.max(...edit.formats.map((f) => f.duration));
    slider.max = String(duration);
    buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(i === index)));
    const summary = edit.formats.map(({ label, duration: length, shots }, i) => {
      const track = shots.map((s) => `<span class="${s.kind}" style="width:${(s.end - s.start) / duration * 100}%">${s.label}</span>`).join("");
      views[i]!.lane.innerHTML = `<span>${label}</span><div class="demo-track">${track}</div><span>${seconds(length)}</span>`;
      const moved = shots.filter((s) => s.kind === "moved").length;
      return moved ? `${label} +${seconds(length - edits[0]!.formats[i]!.duration)} · ${moved} shots moved` : `${label} · unchanged`;
    });
    result.textContent = index ? summary.join("   /   ") : "Try “Hold the diner” to add 1.25s only in widescreen.";
    pause();
  }
  const buttons = edits.map(({ label }, i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.onclick = () => choose(i);
    find(".demo-choices").append(button);
    return button;
  });
  choose(0);
  const onHide = () => { if (document.hidden) pause(); };
  document.addEventListener("visibilitychange", onHide);
  const observer = new IntersectionObserver(([entry]) => { if (!entry?.isIntersecting && playing) pause(); });
  observer.observe(root);
  return () => {
    observer.disconnect();
    document.removeEventListener("visibilitychange", onHide);
    cancelAnimationFrame(frame);
    for (const view of views) for (const video of view.videos) video.pause();
    root.replaceChildren();
  };
}
