# Windows: handoff to the PC

For the Claude session on Danny's Windows PC (the RTX 4090). The Windows port was written on the Mac and passes every test there, but none of it has run on Windows yet. Your job is to prove it on this PC and fix what breaks.

## Now: the Windows half of the first release (written on the Mac, 2026-12-09)

beatsheet is about to be released for the first time, for Mac and Windows together. The first version out is a beta, `0.2.0-beta.1`, to prove installing and updating on real machines before `0.2.0`. The Mac's half is in a draft release on GitHub. This PC's job is the Windows half. Read the README's "To publish a version" paragraphs and the top of `apps/desktop/scripts/release.mjs` first: they say how a release is made and what `npm run release` refuses.

Do these in order, and record each under Results as before.

1. **Pull, and check.** `git pull`, then `npm run check`. If npm has rewritten `package-lock.json` (see Watch out), put it back with `git checkout -- package-lock.json`: a build with uncommitted changes can't be released.
2. **`gh`.** `npm run release` uses GitHub's `gh` command, signed in as Danny. If it isn't installed or signed in, ask Danny (`winget install GitHub.cli`, then he runs `gh auth login` himself).
3. **Give the app its own ffmpeg.** The installer only carries ffmpeg when `apps\desktop\vendor\win32-x64\` holds `ffmpeg.exe`, `ffprobe.exe` and `FFMPEG.txt` (`vendor` isn't in git). What it has to be:
   - ffmpeg 7.1 or later (HEIC), a GPL build with what the Mac's has: libx264, libvpx, libopus, libmp3lame, libvidstab and libdav1d (`scripts/build-ffmpeg.sh` has the Mac's configure line), plus NVENC and whatever else the engine uses on Windows. Check what the engine asks ffmpeg for before choosing.
   - It's under the GPL, so the exact sources it was built from go out beside the app. Put them in `apps\desktop\vendor\win32-x64\sources\`; `npm run release` uploads that folder and refuses when the app carries ffmpeg and it's empty. If a source archive has the same name as one of the Mac's but isn't the same file, rename it.
   - `FFMPEG.txt` says what it is, where each piece came from and its SHA-256, as the Mac's does (`apps/desktop/vendor/darwin-arm64/FFMPEG.txt` on the Mac; the top of `build-ffmpeg.sh` writes it).
   - Make it repeatable: a script in `scripts/` that fetches or builds it with pinned SHA-256s, as Rubber Band's install is pinned. A ready-made GPL build is fine if its publisher gives the matching sources; building from source is better if it's not a day's work. Ask Danny before downloading anything.
   - Then prove the installed app uses it: with no ffmpeg on the PATH, a project still imports footage and exports.
4. **Build and install.** `npm run dist`, then run `apps\desktop\release\dist\beatsheet-0.2.0-beta.1-x64-setup.exe` from Explorer as Danny would, not from inside Claude's container. On the installed app, do the checklist steps that have never been done: export (10), recording (12), and SAM 3.1 cut-outs (14), plus the app opening, an agent turn, and **Get Beta Versions** being ticked in Help (it's a beta, so it should be).
5. **Add it to the draft.** With everything above working:
   - If you changed no tracked files: check out the commit the draft was made from (`gh release view v0.2.0-beta.1 --json targetCommitish`), run `npm run dist` and `npm run release`, and go back to `main`. Write up Results only after that, since the write-up is itself a commit.
   - If you had to change code: commit and push it, `npm run dist`, then `npm run release -- --replace`, which deletes the Mac's draft and starts it again from this PC's build. Say so at the top of Results, with the commit: the Mac then has to pull, `npm run dist` and `npm run release` to put its half back.
   - `npm run release -- --dry-run` first, either way. It sends nothing and says what would go.
6. **Don't publish.** The draft is Danny's to publish. Don't delete a release other than through `--replace`, and don't make a tag.

Still open after this, for later sessions: signing the installer (Danny is getting the certificate; until then SmartScreen warns, and the release notes say how to get past it), and proving an update: once `0.2.0-beta.1` is published and installed, a `0.2.0-beta.2` should arrive by itself.

## Start here

1. `git pull` on `main`: the Mac may have pushed since.
2. This clone was made without symlinks, so the recipes in `.claude/skills` aren't linked. Ask Danny to turn on Developer Mode (Settings → System → Advanced), then run:
   ```powershell
   git config core.symlinks true
   git checkout -- .claude/skills AGENTS.md
   ```
3. Read `CLAUDE.md`, then the README's **Windows** section: Before you start, Run it, and its **Test checklist** (steps 1–17).
4. Work through the checklist in order. Fix what breaks as you go, and record each step under Results below.

## How to work

- **Commits:** commit straight to `main` and push. Danny doesn't want branches. Pull before you start, and again before you push: the Mac pushes too.
- **The Mac must keep working.** Platform differences live behind the seams in `packages/engine/src/platform.ts`, with tests in `packages/engine/test/platform.test.ts`. Change shared code only in ways that are safe on macOS. `packages/schema` stays pure. `npm run check` passes before every push.
- **Ask Danny first** before installing anything (the `winget` lines in the README included), and before anything that spends money (ElevenLabs credits, fal).
- **Secrets:** never read or print a key or token: not Credential Manager, not settings, not the Hugging Face token for SAM 3.1. Danny pastes the token into Settings himself. Services are used only through beatsheet's own tools.
- **Footage:** a project made on the Mac points at its footage by Mac paths. Test with footage that's on this PC.

## What's most likely to need work

From the README's "Not proved yet":
- Muse Code may not run on Windows at all.
- Codex's sandbox on Windows.
- Word timings for Windows' built-in voices.
- SAM 3.1's video path on `triton-windows`.
- HEIC photos, which need ffmpeg 7.1 or later.
- On the 5070 (12 GB): whether SAM 3.1 fits in memory.

## Notes from the session that wrote the port

- **SAM 3.1:**
  - It does photos too, as one-frame videos, so there's one 3.5 GB download. If photo cut-outs disappoint, the fallback is Meta's image model with the `facebook/sam3` checkpoint.
  - Least certain in the worker (`packages/engine/native/sam-cuda-worker.py`): point prompts (`cut_out` with `point`, and the fallback when a box finds nothing; patched after a review found they came back empty), and boxes. A box is used as an example of what to find, keeping the match that best fills it.
  - Workarounds for Meta's sam3#544 and #523 stay harmless if upstream fixes them.
- **Switches for testing SAM:**
  - `BEATSHEET_SAM_TRITON=0` runs the three Triton steps on the processor.
  - `BEATSHEET_SAM_LOW=1` puts the 4090 in the 5070's 12 GB mode.
  - The install log says whether Triton works on the card.
- **Helpers:** the C# helpers (keys, Windows voices) are compiled on first use by Windows PowerShell 5.1 into `%LOCALAPPDATA%\beatsheet\bin`. A failure shows as "Couldn't build the … helper"; deleting that folder forces a rebuild.
- **Without SAM:** OpenCV runs through `uv run` (`opencv-contrib-python-headless` 4.10.0.84) with a pinned 230 KB face model in `%LOCALAPPDATA%\beatsheet\models`.
- **Voices:** only the SAPI desktop voices (David, Zira) show up; the newer "natural" Narrator voices aren't reachable that way. Kokoro runs PyTorch on the processor and hasn't been tried.
- **Agents:**
  - Hosted Claude Code needs Git for Windows for its Bash tool, and gets PowerShell rules that deny reading Credential Manager.
  - Codex runs with `sandbox: "workspace-write"`, which may behave differently on Windows.
  - Muse Code may not exist for Windows.
- **The app:**
  - Ctrl+Shift+I is Add Footage, so the developer tools are on F12.
  - Recording takes a whole screen, with no window picker (the PC's own sound isn't wired up).
  - `explorer.exe` returns exit code 1 even when "Show in File Explorer" works; that's ignored on purpose.

## Reporting back

Messages from this PC can't reach the Mac session, so this file is the channel. After each step, update the Results table and push. When you finish, or get stuck on something only Danny can do, say so at the top of Results.

## Results

Status: in progress on the PC (2026-10-26). Engine, CLI, MCP server and a hosted Claude Code turn all work on synthetic footage. beatsheet now runs from the Start menu, outside Claude's container (see the note below the table), and found the keys and the Hugging Face token by itself. Danny's `kids-room` project has a narrated cut. SAM 3.1 installed and ran on the 4090 but failed at its last tidy-up (fixed). Next: Danny restarts beatsheet and installs SAM 3.1 again, and asks the agent for a song from ElevenLabs.

| Step | Result | Notes | Commit |
| --- | --- | --- | --- |
| 1. doctor | ✓ | "All set" once uv was installed (winget, Danny's OK) and Developer Mode turned on (on this build it's Settings → System → **Advanced**, not "For developers"), then the links checked out again. Codex and Muse not installed. | |
| 2. npm run check | ✓ | Passes, before and after pulling a0835b4 (104 tests). | |
| 3. app opens | ✓ | `npm run desktop` failed to build: the desktop build's esbuild plugin took `C:\…\main.ts` for a package name and marked it external. Fixed. Setup renders, with the 4090 and 24 GB. Danny: dark title bar, the menu, and Ctrl+Shift+O goes home. | dcbbff0 |
| 4. agents sign in | partly | Claude Code: installed, "Signed in", made the default. Codex not installed; Sign in not needed, so not tried. | |
| 5. keys in Credential Manager | ✓ | Danny: the ElevenLabs key says "in Credential Manager", Credential Manager lists `beatsheet:elevenlabs`, and removing and adding it again works. | |
| 6. import 4K HEVC + HEIC | partly | CLI import of synthetic footage (a 4K HEVC clip made with `hevc_nvenc`, a 1080p clip, a 12 MP JPEG): proxies, posters and strips in about a second. Real footage: Danny made `kids-room` in the app from `Videos\Kids' Room` (116 JPEGs, 6 PNGs, 8 phone HEVC clips from 1080p to 1632×2176, most at 120 fps, two of 3 minutes), and every preview, poster and strip was made (268 files in `.cache`). No HEIC in the album (skipped for now); smooth scrubbing not asked yet. | |
| 7. song analysis | partly | CLI: 120.01 BPM on a synthetic 120 BPM song (uv and librosa). Studio still to do. | |
| 8. agent turn, key refused | partly | In `kids-room` the hosted Claude Code agent logged the footage, wrote the brief (a 60 s narrated build story for Reels, TikTok and Shorts) and handed off over three turns. The approval card and the key refusal still to try. | |
| 9. edit, notes, undo | partly | The agent built a 31-shot cut with 15 lines narrated by ElevenLabs. Danny's notes went through: two done with replies, one queued. Dragging in the timeline, Alt, undo and redo still to try. | |
| 10. export | | | |
| 11. voices, Kokoro | partly | `list_voices` gives David and Zira. Narrating worked, but every word was timed 1.5× late: SAPI times its events by the voice's own rate (16 kHz for both), and the helper wrote 24 kHz. At 16 kHz both voices' word starts match the audio to the millisecond (checked with silence detection). A bookmark can't measure the rate instead: David adds 0.2 s after it, and without a full stop it fires mid-line. Listen, captions in the player, and Kokoro still to do. | 4497d1b |
| 12. recording | | | |
| 13. subjects without SAM | partly | On the synthetic clips: `find_subjects` ran OpenCV through uv (8 s) and `track_subject` followed a box; `cut_out` says it needs SAM 3.1. It also found a "person" in a test pattern with no people, so watch for false positives on real footage. Faces and the blur in the studio still to do. | |
| 14. SAM 3.1 install and cut-outs | ✕ twice | First try failed at `uv venv`: "Missing expected target directory for Python minor version link". The app had been started from a Claude desktop session, so it ran in Claude's container (below), and uv's junction pointed at a path that exists only there; the installs and doctor now say so up front. Second try, from the Start menu: everything installed, the model loaded in 21.1 s on the 4090 (25.8 GB), Triton ok, and then it ended in "EPERM, Permission denied" deleting uv's 4.8 GB cache. On Windows uv hard-links the packages to its cache (torch's DLLs have two links), and the check's Python still had them loaded. Fixed for SAM and Kokoro: the cache goes before anything runs, and a failed tidy-up is logged, not fatal. Installing again needs no download (the model is there). | 7a86355, 8790ad4 |
| 15. Recycle Bin | ✓ | Through the engine (`trashProject`, what Home's menu calls): `synthtest` went to the Recycle Bin in 0.7 s with its original location, and Restore brought it back whole. The Home menu itself not clicked. | |
| 16. npm run app | ✓ | Built `apps\desktop\release\beatsheet-win32-x64\beatsheet.exe`, and `beatsheet.lnk` is in the real Start menu (not Claude's copy), working in the repo. Danny opened it from there: started by Explorer, in no package, serving the studio on 47219. Its settings were new, so Setup showed every key (and the Hugging Face token) as missing, though they were all still in Credential Manager: which keys are added was noted only in settings, and those were in Claude's copy. Fixed: Settings now checks keys it doesn't list against Credential Manager (the Keychain on the Mac) once a run, and lists the ones that work. With fresh settings it found all five and the token in 2 s. | beaa378 |
| 17. 5070 | | | |

**Also checked on the PC.** On a throwaway `synthtest` project: `assemble` and `render --draft` (a 30 s vertical draft in 32 s, −13.9 LUFS); `node scripts/mcp-smoke.ts synthtest --frame` (33 tools, edits, a refused bad edit, a branched cut, a frame in 2.6 s); `node scripts/agent-smoke.ts claude --project synthtest` (the hosted session ran a whole opening turn: logged footage, fetched fonts, previewed looks, loaded the montage recipe through the link and handed off, with no errors or approval cards).

**Watch out:**
- npm 11.9 on the PC rewrites `package-lock.json` without its `libc` fields after `npm install`. Don't commit that from the PC.
- Claude's desktop app on Windows is an MSIX package, and everything a session in it starts (terminals, `npm run desktop`) runs in its container. `%LOCALAPPDATA%\beatsheet`, first made from inside it, went to `%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Local\beatsheet`: settings made in such an app aren't the ones a normal launch sees, and links made there break (SAM's Python). A file put in a folder that already exists outside (a probe in the Start menu's Programs) is written in place, and Credential Manager isn't affected. `fs.realpathSync.native` shows the real path, which is how doctor and the installs now tell, but only while the real folder doesn't exist: once a normal launch had made it too, a process in the container still saw Claude's copy at the real path, and realpath gave nothing away. Claude's copies of `beatsheet` and `uv` went to the Recycle Bin on 2026-10-28 (Danny's OK), and sessions here now see the real folder.
