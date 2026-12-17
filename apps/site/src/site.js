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
