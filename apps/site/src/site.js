// Start gallery previews near the viewport. With reduced motion, leave playback to the visitor.
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const videos = [...document.querySelectorAll("video[data-src]")];
if (still) {
  for (const video of videos) {
    video.src = video.dataset.src;
    video.preload = "metadata";
    video.controls = true;
  }
} else {
  const watch = new IntersectionObserver(
    (entries) => {
      for (const { target: video, isIntersecting } of entries) {
        if (isIntersecting) {
          if (!video.src) video.src = video.dataset.src;
          video.play().catch(() => {});
        } else if (video.src) {
          video.pause();
        }
      }
    },
    { rootMargin: "200px" },
  );
  for (const video of videos) watch.observe(video);
}

// Posters double as direct links when scripts or the dialog API aren't available.
const screening = document.querySelector(".screening");
const player = screening.querySelector("video");
const picker = screening.querySelector('[role="group"]');
const canPreview = matchMedia("(hover: hover) and (prefers-reduced-motion: no-preference)");
for (const film of document.querySelectorAll(".film")) {
  const cuts = [...film.querySelectorAll(".film-cut")];
  const title = film.querySelector("h2").textContent;

  function showCut(cut) {
    const switching = player.hasAttribute("src");
    const resume = !switching || !player.paused;
    const time = switching && film.hasAttribute("data-matched-cuts") && !player.ended ? player.currentTime : 0;
    const preview = cut.querySelector("video");
    player.poster = preview.poster;
    player.style.aspectRatio = preview.width + " / " + preview.height;
    player.setAttribute("aria-label", title + " · " + cut.textContent.trim());
    player.src = cut.href;
    // A seek before the metadata arrives sets the new video’s initial playback position.
    if (time) player.currentTime = time;
    if (resume) player.play().catch(() => {}); // Native controls remain available if autoplay is blocked.
    for (const [i, button] of [...picker.children].entries()) {
      button.setAttribute("aria-pressed", String(cuts[i] === cut));
    }
  }

  for (const cut of cuts) {
    const preview = cut.querySelector("video");
    const reset = () => {
      if (!preview.hasAttribute("src")) return;
      preview.removeAttribute("src");
      preview.load();
    };
    cut.addEventListener("pointerenter", (e) => {
      if (!canPreview.matches || e.pointerType === "touch" || screening.open || navigator.connection?.saveData) return;
      preview.src = preview.dataset.preview;
      preview.play().catch(() => {});
    });
    cut.addEventListener("pointerleave", reset);
    cut.addEventListener("click", (e) => {
      if (!screening.showModal || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      reset();
      screening.querySelector("h3").textContent = title;
      picker.replaceChildren(...cuts.map((option) => {
        const button = document.createElement("button");
        button.textContent = option.textContent.trim();
        button.onclick = () => {
          if (option.href !== player.src) showCut(option);
        };
        return button;
      }));
      screening.showModal();
      showCut(cut);
    });
  }
}

screening.querySelector("header button").onclick = () => screening.close();
screening.addEventListener("click", (e) => {
  if (e.target === screening) screening.close();
});
screening.addEventListener("close", () => {
  player.pause();
  player.removeAttribute("src");
  player.load();
});
