// The site's two moving parts: the strip in the header swaps its song every few seconds, and a recipe's preview
// loads and plays only while it's on screen. Someone who has asked for less motion gets neither: the strip holds
// still and the previews get controls instead.
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

const strip = document.querySelector(".strip");
if (strip && !still) {
  let visible = true;
  new IntersectionObserver(([entry]) => (visible = entry.isIntersecting)).observe(strip);
  setInterval(() => {
    if (visible && !document.hidden) strip.dataset.song = strip.dataset.song === "a" ? "b" : "a";
  }, 3800);
}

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
