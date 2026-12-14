/** The reviewer needs only this page and the Worker it came from. Keep the link out of referrers,
 * and keep all titles, reviewer names and comments out of the HTML and script source. */
export function page(): string {
  return String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex,nofollow">
<title>Review · beatsheet</title>
<style>
:root {
  color-scheme: dark;
  --bg: #121110; --panel: #191816; --well: #0d0c0b; --line: #2d2a26; --rule: #423e37;
  --text: #ede8dd; --dim: #aaa293; --accent: #ffcb3d; --good: #86c59a; --warn: #fa866a;
  --mono: ui-monospace, "SF Mono", Menlo, monospace;
}
* { box-sizing: border-box }
[hidden] { display: none !important }
body { background: var(--bg); color: var(--text); margin: 0; font: 15px/1.45 "Helvetica Neue", Arial, sans-serif; overflow-wrap: anywhere }
main, header { max-width: 1440px; margin: auto; padding: 0 clamp(16px, 4vw, 48px) }
header, .row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap }
header { min-height: 64px; border-bottom: 1px solid var(--line); padding-block: 12px; gap: 8px }
header b { font-size: 17px; margin-right: 6px }
.label { font: 600 11px/1.2 "Arial Narrow", sans-serif; letter-spacing: .1em; text-transform: uppercase; color: var(--dim) }
#expiry { margin-left: auto; font-size: 13px; color: var(--dim) }
.heading { margin: 24px 0 16px }
h1, h2, p, ul { margin: 0 }
h1 { font-size: clamp(20px, 3vw, 28px); line-height: 1.2; letter-spacing: -.02em }
h2 { font-size: 17px }
#version { color: var(--accent); font: 500 13px/1.4 var(--mono); border: 1px solid var(--rule); padding: 2px 6px; border-radius: 3px }
#review { display: grid; grid-template-columns: minmax(0, 1fr) clamp(344px, 30%, 416px); gap: 24px; align-items: start; padding-bottom: 48px }
#review.view { grid-template-columns: 1fr }
.player { position: sticky; top: 16px }
video { display: block; background: #000; border-radius: 5px; width: 100%; max-height: 75vh; aspect-ratio: auto 16 / 9; object-fit: contain }
#watch { margin: 12px 0; color: var(--dim); font-size: 13px }
aside { min-width: 0; border: 1px solid var(--line); border-radius: 8px; background: var(--panel) }
form, .notes, li { padding: 16px 20px }
form { display: grid; gap: 12px }
label { display: grid; gap: 6px }
input, textarea, button { font: inherit; color: inherit; border: 1px solid var(--rule); border-radius: 3px; padding: 8px 12px; min-width: 0 }
input, textarea { width: 100%; background: var(--well); font-size: 16px }
textarea { min-height: 86px; resize: vertical }
button { background: transparent; cursor: pointer; font-weight: 500; font-size: 14px; min-height: 40px }
button:hover:enabled { border-color: var(--dim) }
button:disabled { opacity: .5; cursor: default }
.primary { background: var(--text); color: var(--bg); border-color: var(--text); font-weight: 600 }
.primary:hover:enabled { background: white }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }
.actions button { flex: 1 }
#when, .jump { color: var(--accent); font: 13px/1.4 var(--mono); background: transparent }
#when, #refresh { margin-left: auto }
#refresh, .jump { border: 0; min-height: 32px; padding: 0 }
#refresh { font-size: 13px; color: var(--dim) }
#refresh:hover, .jump:hover { text-decoration: underline }
.notes, li { border-top: 1px solid var(--line); padding-block: 12px }
ul { padding: 0; list-style: none }
li p { white-space: pre-wrap }
li b { font-size: 14px }
.approved { color: var(--good); font-size: 13px }
#empty, #notice, .hint { font-size: 13px; color: var(--dim) }
#notice { color: var(--good) }
#empty { padding: 0 20px 16px }
#status { margin: 24px 0; color: var(--dim) }
#notice:empty, #status:empty { display: none }
#notice.error, #status.error, #playback { color: var(--warn) }
#reload { text-underline-offset: 3px; color: var(--text) }
@media (max-width: 820px) {
  header { min-height: 52px }
  #review { grid-template-columns: minmax(0, 1fr); gap: 8px }
  .player { position: static }
  .heading { margin: 16px 0 12px }
  video { max-height: 55vh }
  form, .notes, li { padding-inline: 16px }
}
@media (max-width: 460px) {
  header .label { display: none }
  #expiry { font-size: 12px }
}
</style>
</head>
<body>
<header>
  <svg aria-hidden="true" width="28" height="28" viewBox="0 0 1024 1024">
    <rect x="68" y="68" width="888" height="888" rx="196" fill="#191816" stroke="#423e37" stroke-width="8"/>
    <path d="M192 888h640" stroke="#423e37" stroke-width="12"/>
    <rect x="304" y="208" width="112" height="608" fill="#ede8dd"/>
    <circle cx="608" cy="640" r="176" fill="#ffcb3d"/>
  </svg>
  <b>beatsheet</b><span class="label">Review</span><span id="expiry"></span>
</header>
<main>
  <noscript>Turn on JavaScript to watch this review.</noscript>
  <div id="status" role="status">Opening review…</div>
  <div id="heading" class="row heading" hidden><h1 id="title"></h1><span id="version"></span></div>
  <div id="review" hidden>
    <div class="player">
      <video id="video" controls playsinline preload="metadata" aria-labelledby="title"></video>
      <p id="playback" role="alert"></p>
      <p id="watch"></p>
    </div>
    <aside id="feedback" aria-label="Feedback">
      <form id="form">
        <label><span class="label">Your name</span><input id="by" required maxlength="60" autocomplete="name"></label>
        <label><span class="row"><span class="label">Your note</span><span id="when"></span></span>
          <textarea id="text" required maxlength="2000" placeholder="What would you change here?"></textarea>
        </label>
        <div class="row actions">
          <button id="send" type="submit" class="primary">Send note</button>
          <button id="approve" type="button">Approve</button>
        </div>
        <p class="hint">Anyone with this link can see your name and feedback.</p>
        <p id="notice" role="status"></p>
      </form>
      <div class="row notes"><h2>Feedback</h2><button type="button" id="refresh">Refresh</button></div>
      <p id="empty">No feedback yet for this version.</p>
      <ul id="notes"></ul>
    </aside>
  </div>
</main>
<script>
"use strict";
const el = id => document.getElementById(id);
const video = el("video"), by = el("by"), text = el("text"), form = el("form");
const base = location.pathname.replace(/\/$/, "");
let revision, pinned, closed = false, sending = false, request = 0;
function time(t) {
  const tenths = Math.round(t * 10);
  return Math.floor(tenths / 600) + ":" + String(Math.floor(tenths / 10) % 60).padStart(2, "0") + "." + tenths % 10;
}
function notice(message, error = false) {
  el("notice").classList.toggle("error", error);
  el("notice").textContent = message;
}
function stop(message, reload) {
  closed = true;
  video.pause();
  el("send").disabled = el("approve").disabled = el("refresh").disabled = true;
  const status = el("status");
  status.classList.add("error");
  status.textContent = message;
  if (reload) {
    const link = document.createElement("a");
    link.id = "reload";
    link.href = base;
    link.textContent = reload;
    status.append(" ", link);
  }
  status.scrollIntoView({ block: "nearest" });
}
function unavailable() {
  el("review").hidden = el("heading").hidden = true;
  el("expiry").textContent = "";
  video.removeAttribute("src");
  video.load();
  stop("This review link has expired or is no longer available. Ask the editor for a new link.");
}
function stale() {
  stop("The editor published a new version. Copy any unsent note before switching.", "Open latest version");
}
function feedback(notes) {
  el("empty").hidden = notes.length > 0;
  el("notes").replaceChildren(...notes.sort((a, b) => a.t - b.t).map(note => {
    const item = document.createElement("li");
    const line = document.createElement("div");
    line.className = "row";
    const name = document.createElement("b");
    name.textContent = note.by;
    item.append(line);
    if (note.approved) {
      const label = document.createElement("span");
      label.className = "approved";
      label.textContent = "✓ Approved";
      line.append(name, label);
    } else {
      const seek = document.createElement("button");
      seek.className = "jump";
      seek.textContent = time(note.t);
      seek.setAttribute("aria-label", "Jump to " + time(note.t));
      seek.onclick = () => {
        video.pause();
        video.currentTime = note.t;
        video.scrollIntoView({ block: "nearest" });
      };
      line.append(seek, name);
      const body = document.createElement("p");
      body.textContent = note.text;
      item.append(body);
    }
    return item;
  }));
}
async function refresh() {
  if (closed) return;
  const seq = ++request;
  try {
    const r = await fetch(base + "/info", { cache: "no-store", redirect: "error" });
    if (seq !== request || closed) return;
    if (r.status === 404) return unavailable();
    if (!r.ok) throw Error();
    const data = await r.json();
    if (seq !== request || closed) return;
    if (revision && revision !== data.revision) return stale();
    if (!revision) {
      revision = data.revision;
      el("title").textContent = data.title;
      el("version").textContent = "v" + data.number;
      const expires = new Date(data.expiresAt);
      el("expiry").textContent = "Expires " + expires.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      el("expiry").title = expires.toLocaleString();
      el("feedback").hidden = !data.comments;
      el("review").classList.toggle("view", !data.comments);
      el("watch").textContent = data.comments ? "Start typing to pause the video and pin your note to that moment." : "View only. Feedback is turned off for this version.";
      el("approve").textContent = "Approve v" + data.number;
      video.src = base + "/video/" + encodeURIComponent(revision);
      el("heading").hidden = el("review").hidden = false;
    }
    el("status").textContent = "";
    if (data.comments) feedback(data.notes);
  } catch {
    if (seq !== request || closed) return;
    if (!revision) return stop("Couldn’t open this review. Check your connection.", "Try again");
    el("status").classList.add("error");
    el("status").textContent = "Couldn’t refresh the review. Check your connection and try again.";
  }
}
async function post(approved) {
  if (closed || sending) return;
  if (!by.value.trim()) {
    by.focus();
    return notice("Enter your name before sending feedback.", true);
  }
  if (approved) {
    if (!confirm("Approve this version of the video as " + by.value.trim() + "?")) return;
  } else if (!text.value.trim()) {
    text.focus();
    return notice("Write a note first.", true);
  }
  sending = true;
  by.readOnly = text.readOnly = el("send").disabled = el("approve").disabled = true;
  notice("Sending…");
  try {
    const body = { revision, by: by.value.trim(), text: approved ? "Approved" : text.value.trim(), t: approved ? 0 : (pinned ?? video.currentTime), approved };
    const r = await fetch(base + "/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), redirect: "error" });
    if (closed) return;
    if (r.status === 409) return stale();
    if (r.status === 404) return unavailable();
    if (!r.ok) {
      const result = await r.json().catch(() => ({}));
      return notice(result.error || "Couldn’t send your feedback. Please try again.", true);
    }
    if (!approved) {
      text.value = "";
      pinned = undefined;
      updateTime();
    }
    notice(approved ? "Approval sent." : "Note sent.");
    await refresh();
  } catch {
    notice("Couldn’t confirm delivery. Refresh feedback before trying again.", true);
  } finally {
    sending = by.readOnly = text.readOnly = false;
    el("send").disabled = el("approve").disabled = closed;
    if (closed) notice("");
  }
}
function updateTime() {
  el("when").textContent = (pinned === undefined ? "At " : "Pinned at ") + time(pinned ?? video.currentTime);
}
video.addEventListener("timeupdate", updateTime);
video.addEventListener("error", () => {
  if (closed) return;
  el("playback").textContent = "Couldn’t play this video. Check your connection or try another browser.";
  void refresh();
});
text.onfocus = () => video.pause();
text.oninput = () => {
  if (!text.value.trim()) pinned = undefined;
  else if (pinned === undefined) {
    video.pause();
    pinned = video.currentTime;
  }
  updateTime();
};
form.onsubmit = event => { event.preventDefault(); void post(false); };
el("approve").onclick = () => void post(true);
el("refresh").onclick = () => void refresh();
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && revision && !sending) void refresh();
});
updateTime();
void refresh();
</script>
</body>
</html>`;
}
