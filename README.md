# beatsheet

[Try an edit in your browser](https://beatsheet-six.vercel.app/#sample) · [Desktop releases](https://github.com/danny-hines/beatsheet/releases) · [Give feedback](https://github.com/danny-hines/beatsheet/issues/new?template=beta-feedback.yml)

A video editor where an AI agent does the editing and you direct it. Drop in a folder of footage and the agent takes the first turn: it watches and logs every clip, sharpens the brief, and comes back with a few directions to pick from. Pick one and it builds a playable cut. From then on you take turns. You watch, leave notes on anything, and send them; it makes the changes and hands the cut back.

The agent is one you already have, on your own sign-in: **Muse Code**, **Codex** (your ChatGPT plan), **Claude Code** (your Claude plan) or **Antigravity** (your Google account: free, Google AI Pro or Ultra). beatsheet runs it inside the app and gives it the tools to edit, look at frames and render.

Under the hood, **nothing is placed at a fixed time unless it has to be**. A shot starts on a word, a beat, a bar of a section, a moment inside a clip, or another shot. Swap the song or re-record a line, and everything that depends on it re-times itself. Dragging a cut in the timeline snaps to those anchors too.

## Run it

**Try it first.** Open the browser sample or choose **Try a sample edit** on the app’s welcome screen. Choose **Hold the diner**. The widescreen cut gains 1.25 seconds and the vertical cut stays exactly the same. Choose **Hold the coast** and both cuts change. The sample works without an account or footage.

**Make your first cut.** On the welcome screen, connect one supported agent and choose **Start using beatsheet**. Drop in a small folder of clips you can share with that agent. Ask for a 15-second cut using only those clips. Pick a direction, watch the cut and press **N** to leave a note on a shot. Send it to the agent and check the change before exporting. Your agent’s usage limits apply. You can skip media generation and online hosting.

**Run from source** with Node.js 24 or later, npm, ffmpeg and ffprobe. See the [Windows setup](#windows) for platform-specific steps.

```bash
npm install
npm run desktop                  # the Mac app, from this folder
npm run app                      # makes apps/desktop/release/beatsheet.app to double-click
npm run dist                     # makes the app people install: a DMG in apps/desktop/release/dist/
npm run dev                      # or the studio in a browser at http://localhost:5180
npm run check                    # typecheck, tests, validate the examples
```

`beatsheet.app` is a personal build linked to this folder: it uses the projects here and the agent CLIs on this Mac. Rebuild it after pulling changes. It needs ffmpeg (`brew install ffmpeg`); opened from Finder, it finds Homebrew's tools through your login shell's PATH.

The app can carry its own ffmpeg instead: `scripts/build-ffmpeg.sh` builds ffmpeg and ffprobe from pinned sources (about ten minutes, once; it needs Xcode's command line tools and uv, and installs nothing), with just what beatsheet uses: x264, libvpx, Opus, LAME, vid.stab and dav1d. The next `npm run desktop` or `npm run app` puts them in the app, ahead of the PATH. It's a GPL build, so the sources it was made from are kept in `apps/desktop/vendor/sources/` to publish with the app.

`npm run dist` makes the app that runs without this folder (after `scripts/build-ffmpeg.sh`): everything it needs is inside it, its projects and the agents' recipes live in `~/Movies/beatsheet`, and it needs no Node, Homebrew or Xcode tools, on macOS 14 or later (Apple Silicon). `npm run dist -- --dir` makes just the app, which is quicker for trying it. With a Developer ID Application certificate in the keychain the app and its DMG are signed and notarized (using the notarytool profile `beatsheet-notary`; make it once with `xcrun notarytool store-credentials beatsheet-notary`), which sends each to Apple and waits for its answer; `--no-notarize` signs without that, for trying things. Without a certificate it's signed for this Mac only and won't open on another.

The installed app updates itself from where `"updates"` in `apps/desktop/package.json` says (an electron-builder publish entry): this repository's releases on GitHub. It checks a little after starting and every few hours, downloads a newer version in the background, then asks once whether to restart; otherwise the update goes in on the next quit. **Check for Updates…** is in the beatsheet menu (Help on Windows). `npm run dist` also writes `latest-mac.yml`, which is how an installed app learns of a version; nothing is uploaded for you. macOS only installs an update into an app signed with a Developer ID. Opening the installed app a second time brings the first forward rather than starting another.

To publish a version: set `"version"` in `apps/desktop/package.json`, commit and push, then on a Mac with the certificate:

```bash
npm run dist
```

```bash
npm run release
```

`npm run release` puts the build in a draft release tagged `v<version>`: the DMG (what people download), the zip, its blockmap and `latest-mac.yml` (what installed apps update from), and the ffmpeg sources from `apps/desktop/vendor/sources/`. The same two commands on the PC, at the same commit, add the Windows installer to that draft. It refuses a build that isn't the one it's describing: another version or commit, uncommitted changes, or a Mac app that isn't signed and notarized. `npm run release -- --dry-run` says what it would do and sends nothing. If the code has moved on since the draft was made, `npm run release -- --replace` deletes the draft and makes it again from this computer's build, and the other computer then builds that commit and adds its own. A draft is seen by nobody; publishing it, on GitHub or with the command the script prints, is what lets installed apps find it, and they take the newest.

There are two channels. A version like `0.3.0` is a stable release, which every installed app takes. A version like `0.3.0-beta.1` is marked as a pre-release on GitHub. Rebuild the site after publishing. It offers stable installers first and links separately to a newer public beta. Before the first stable release, the download buttons explicitly say **Download beta**. Installed apps receive beta updates only with **Get Beta Versions** ticked beside Check for Updates… Installing a beta turns this on by default. Untick it to wait for the next stable release.

## How it works

**Run the site locally.** Build with `SITE_OFFLINE=1 node apps/site/build.mjs` and open `apps/site/dist/index.html`.

**First launch.** Setup asks for one working agent. Each card says whether that CLI is installed and signed in: **Install** runs the official installer, **Sign in** opens the CLI's own sign-in in Terminal, and **Check again** tries it. beatsheet never sees your agent's credentials. Below the agents, one optional step connects services for stills and video (plans your agents are signed in on, or fal, OpenRouter, Gemini, Meta, OpenAI, Runway, Higgsfield or Tein with a key). Every connected service is ready to use at once, and you can optionally set a preferred default in Settings → Making. Other services (ElevenLabs) add voices, music and sound. Each key is verified before it's saved and kept in the macOS Keychain. Setup is under ⚙ (or ⌘,) any time.

**Home.** The app opens on your projects: start a new one at the top, and below it every project, newest first, with a few of its pictures, what's in it and whose turn it is. In a project, ‹ at the top left (or ⇧⌘O) goes back. To delete one, use ⋯ on its card (or right-click it) → **Move to Trash**. Only the project's own folder goes (its cuts, previews, song copy, exports and anything made for it); the footage folders it points at aren't touched, and Finder's Put Back brings it back.

**New project** (⌘N, or from Home, where you can also drop a folder anywhere on the window). Open a footage folder or start from scratch, give it a title and say what it's for. Under More: audience, references, formats, length and a song. A reference is a link, a folder, a file or a note, and each can say what it's for ("match its pacing and titles", "our logo, for the end card"); the agent reads that beside it. The Brief (top bar) edits them later. Your footage stays where it is; beatsheet makes small preview copies, about a minute per 100 files.

**Media.** **+ Add footage** (⇧⌘I) takes photos and videos, whole folders, or both; drop them on the panel too. Adding a folder again picks up what's new in it. Old video comes in too (DV and AVI from a camcorder, MPEG-2 from a DVD, AVCHD): what's interlaced or has pixels that aren't square plays from a copy beatsheet makes in the project, each field a frame, so fast moves don't comb; the original stays where it is (footage brought in before beatsheet did this gets its copy the next time the project opens). A long file (a whole tape) can be **split at its cuts** in Inspect, each shot marked as a moment.

**What's said.** Inspect → **What's said** transcribes a clip: every word with its time, a line at a time, each a click from where it's said; the agent does it with `transcribe` and searches it with `transcript`. Who does it depends on the computer and the keys, and Auto decides: **Whisper** runs right on your computer, free, with nothing sent anywhere (Settings → Transcription installs it for what you have: the NVIDIA build on a PC with an NVIDIA card, Homebrew's on a Mac, which uses Apple silicon, or a smaller model on the processor anywhere else, and it times itself so Auto knows whether your computer is quick at it). Whisper's install also adds **who's speaking** (about 60 MB, sherpa-onnx on the processor, for every system), so a family tape can say who said what without leaving the computer. On a slow laptop with a key, Auto sends the audio to a service instead: **ElevenLabs Scribe** (about 22¢ an hour; tells speakers apart and marks laughter) or **OpenAI's Whisper** (about 36¢ an hour). Tick **Who's speaking** to leave out the ones that can't tell people apart, or set your own order in Settings. Click a speaker to say who it is (someone in the cast, or someone new, who joins it): their voice is then looked for in your other clips, and they're named wherever they're heard, so Grandpa is Grandpa on every tape. A cast member lists the clips they're **heard in** beside the ones they're seen in. Faces and voices join up by themselves: in a clip with both, the voice talking while a face is on screen is that person's, so naming someone by their face (**Cast…** in People & things) names their voice too, and the other way round, and from there they're found by voice in your other clips. Someone talking off camera (whoever's filming) isn't given anyone's face.

**Restore dialogue from a phone or camera.** Install **NVIDIA RE-USE** in **Settings → Restoring** on Mac or Windows. Open a clip in **Inspect → Sound**, choose **NVIDIA RE-USE**, set the strength and click **Restore speech**. Compare **As recorded** and **Cleaned**, especially where people talk over each other. RE-USE can suppress the second voice, so Auto leaves this choice to you. The audio stays on your computer. [How speech restoration works](docs/EDITING.md#restoring-dialogue).

**Old footage, stems & changing clips.** Inspect → **Sound** cleans the voices in a clip with **DeepFilterNet** (free, on your processor) or ElevenLabs' **Voice Isolator** (12¢/min); tick **Keep music & ambience (Demucs)** to run local MIT-licensed **Demucs (`htdemucs`)** first so only the vocal stem is cleaned and background music stays untouched. Inspect → **Stems & pitch** splits any clip or song into 2 or 4 stems (`separate_stems`) and shifts voice pitch (`-12..+12` semitones) or pitch-preserving speed with **Rubber Band** (`shift_audio`, vocal-only with Demucs). Inspect → **Restore** denoises, steadies, interpolates (RIFE) and upscales (Real-ESRGAN / SeedVR2) into an in-step clip version. Inspect → **Relight** gives any clip a new lighting setup using 24 built-in 3D lighting sphere presets (or a sphere extracted from any reference film still via `extract_light_sphere`, shareable across `/look`). Inspect → **Character swap** (`swap_character`) replaces a person in footage with a `@cast` character using local Apache-2.0 MediaPipe face mesh (**Fast**) or silhouette + depth + mesh (**Advanced**) through Seedance 2.5 (routing real people automatically to Tein, with optional Rubber Band voice shift). Inspect → **Act it yourself** (`track_performance`, `transfer_performance`) tracks 52 ARKit blendshapes + 3D head pose from your camera recording, strips your identity into a neutral 3D clay head (`kit:ClayHead`), and transfers every micro-expression onto any character or shot board. Settings → **Restoring** installs DeepFilterNet, NVIDIA RE-USE, Real-ESRGAN, RIFE, Demucs and MediaPipe Vision Prep on demand.

**Record ▾** beside it records into the project:

- **Screen:** macOS's own picker chooses a window, an app or a display, with your microphone if you like. It counts three, then records; stop from the dialog or the menu bar.
- **Camera:** the Mac's camera or one plugged in, with sound.
- **Voice:** just the microphone, with a level meter.

You can pause, watch it back, and keep it or go again. Recordings are saved as MP4 (M4A for sound) in the project's `recordings/` folder and listed under Recordings like any other footage. (File → Record Screen… is ⇧⌘R.)

**Turns.** The bar at the top says whose turn it is.

- *Agent's turn:* it's working. Watch it in the agent panel, or stop it. If beatsheet was closed partway through (or the agent stopped), the panel says so: **Carry on** picks up in the same conversation, or **Take the turn back**.
- *Your turn:* it handed something back. It might ask you to **choose** a direction (with key frames to look at), **review** a cut, or **provide** something it needs (a song, more footage). Answer, reply in your own words, leave notes, or **Skip** the question. The card also says what changed during its turn, with **Undo that turn** to put it all back.

**Review timing.** In the Agent tab, compare the cut before the last turn with the saved cut now, including your later edits. Each format shows which shots, music cues and effects moved, changed length or changed source time. Click an item to jump to it, or **Compare** to scrub the two frames together. The snapshot keeps the earlier edit but previews use the media and scene code available today. Timing that needs a coded scene’s events must be checked in the main preview. If a music section was renamed, choose a replacement to repair its anchors in one undoable edit when the change is safe across formats and respects locks.

**Notes on anything.** Press N, or use the ✎ and right-click menus:

- a shot, line, section or music cue on the timeline;
- a stretch of the timeline (⇧-drag along the ruler; a plain drag moves the playhead);
- a region of the frame (drag on the player);
- a clip in the media library ("use this somewhere").

Each note attaches to the composer like an attachment, and nothing goes out until you press Send, so you can send a pile of notes in one go. The agent reads them with `get_batch`, makes scoped changes, checks frames, and answers each one. The Notes tab keeps the history, including notes it handed back with a question.

**Cuts.** One project can hold any number of cuts: a 15-second vertical teaser, a long narrated YouTube version, a soft version and a bouncy one. They share the footage and its logging; each has its own length, formats, music, shots and notes. The cut menu next to the project name switches between them, renames or deletes one, and **+ New cut…** (⇧⌘N) makes one. A **fresh start** is a blank slate, with no shots and no music: keep the shape and length for another roll of the dice, or pick others for a long YouTube version or a vertical teaser, and the agent works out again which footage, story and music suit this cut's own goal, audience and shape, without leaning on your other cuts. (Without the agent you get the empty cut to fill yourself.) A **variation** copies a cut, keeping its length and shape, and the agent changes what you ask: funnier, slower, another song. The agent also makes variations on its own; they're marked "by the agent".

**Cut templates.** Open the cut menu and choose **Save as template**. Select the text, images or clips you’ll replace. Later, choose **Use template** and pick material from the same project. The result is a new cut with the original timing, formats and sound, and no review notes. Video replacements must cover trims, playback speed and dissolves in every format. Locked shots, tracked subjects, sync points and coded scenes stay in the template as they are. The project still shares its media and look across cuts.

Each cut has **its own conversation** with the agent, so one cut's back-and-forth doesn't steer another. Switching cuts brings back that cut's conversation; a new cut starts a new one. The agent works on one cut at a time: while it's busy on one, the others say so, with a link to it.

**Narration.** Any cut can have a voiceover. The agent writes the lines and voices them with `narrate`, and every word is timed, so cuts and titles can land on a word. Inspect (with nothing selected) shows the cut's voice; change it and **Voice the lines** reads them again. Select a line to edit its words or how it's said, play it, or voice just that line; only lines whose words or voice changed are read again. **Settings → Voices** is where voices come from:

- **ElevenLabs** (with a key): its library, and any voices of your own. Design a voice from a description or clone yours on elevenlabs.io (Settings links there) and it shows up in the list. Narration reads with Eleven v4, falling back to Multilingual v2 for a voice or plan that can't use it.
- **Kokoro**, installed on your Mac with one click (about 1.5 GB in beatsheet's own folder, **Remove** takes it away): an open voice model, free and offline, far more natural than the built-in voices. Not tested end to end yet.
- **The Mac's own voices**, always there. The ones macOS ships sound robotic; free Premium and Enhanced voices download from System Settings → Accessibility → Spoken Content → System voice → Manage Voices.

Listen to any of them, and choose the one new narration uses. Each cut can pick its own.

**Designed scenes.** Shots don't have to be footage. A designed shot is a React component the agent writes (`write_scene`), compiled as it's saved and played live in the player, so its edits show up while you watch. Or it's one from the kit, with no code: titles, kinetic type, a stat counting up, cards, a quote, a before/after split, a photo wall, polaroids, a phone showing the real site (`capture_page` takes the screenshot, scrolling if it's long), labelled callouts, and overlays like a viewfinder or a flash. Scenes move with the narration: a label lands on the word that names its part. They can be 3D too: the agent imports the product's own CAD files (`import_file`) and pulls the model apart with each part labelled. Select a designed shot to see its scene and tweak its props. A scene that breaks shows its error in red over the shot's card, which is also what the agent sees when it looks at the frame. Scenes live in the project's `scenes/` folder, or under its `codeRoot` (Sparkade's points at its own Remotion project; those scenes need that project's context, so they show as cards with the error).

**Brand kits.** Open **Brand** in a project to preview and apply an identity in landscape and portrait. Start from your project’s look, a public website, a brief or a shared kit. Combine original logo variants, named colours, type and font files, art direction, motion, sound and editable graphics. Choose **Save as brand graphic** on a designed shot to keep its layout and choose what can change. **Save to library** makes a kit available in New project. Projects keep their own files and can preview shared updates before pulling them. [Editing with a brand kit](docs/EDITING.md#brand-kits)

**Blender show kits.** Open **Show kits** and try **Side A**. Put your own screen recording on a moving phone, switch between landscape and vertical camera angles and cover a cut with a spinning vinyl record. Playback, screen changes and export work without Blender installed. Save your own scenes for the next episode from **Inspect → Save to show kit**. [Using and making show kits](docs/EDITING.md#blender-show-kits)

**Look and captions.** The project look holds colours, fonts, grain and the footage grade (warmth, tint, saturation, contrast, brightness, fade, vignette and three colour wheels). A brand kit supplies the graphics identity across cuts while keeping the footage treatment local. For personal projects, `palette` reads the footage's colours and `add_font` brings in a Google font. The agent can offer several looks on your own footage with `preview_looks`. Adjust the look under Inspect with nothing selected. Captions show the narration a phrase at a time with the spoken word highlighted. A shot whose own type already says the words can turn them off.

**Sound.** The timeline's Sound lane holds sound effects, each started on an anchor like a shot: whooshes into scene changes, pops as cards land, an impact on a reveal. Seventeen are built in, made for beatsheet; with an ElevenLabs key the agent can make others from a description (`generate_sfx`). Music dips under the voice by itself. `fit_music` cuts the song on bar lines so its real ending lands on the last frame, and the final render is mastered to −14 LUFS with a limiter, so it's as loud as everything else on social.

**Review pass.** Before handing a cut back, the agent renders a small copy and calls `review_cut`: a programmatic **PASS / FAIL verification report** (DOM layout edge-clip, safe-margin, caption safe-zone, text-overlap, broken-media and scene-error checks; blank-frame, freeze and strobe checks; audio silence and loudness; timeline diagnostics), a contact sheet of the whole cut, and a design pass of every designed shot larger (entering, midway, settled). `narrate` also accepts `tighten: true` to trim dead leading/trailing silence, shift word timestamps, and tighten pauses automatically.

**Taste.** Designed scenes start from a design system for the project (its look, a motif from the product or from what's in the footage, a motion character), written down as `DESIGN.md`. The moments that carry a video are written for the project; the kit is for quick utility shots. A project without a look of its own draws in plain neutrals, never another brand's colours.

**People, faces and cut-outs.** Select a clip in the library to find the faces and people in it (Apple's Vision framework, on your Mac, about a second a clip), or box anything to follow it. Then, on a shot:

- blur a stranger's face;
- add a name tag that follows someone;
- add a spotlight;
- keep someone in a vertical crop of landscape footage.

**Cut out** lifts people or things out of a photo or clip as transparent assets that line up over their source. That's how you get a title tucked behind someone, or a photo popping back into colour one person at a time. Shots can come in with a pop, fade, slide or zoom. The agent has all of this too, and the July 4 demo project has a cut showing it off.

**Cut out anything you describe.** Settings → On this Mac → SAM 3 → **Install** sets up Meta's Segment Anything 3 (the [MLX port](https://github.com/Deekshith-Dade/mlx_sam3)) on your Mac's GPU. One click does it all: uv (only if you don't have it), a Python of its own, the port's locked packages and the 3.4 GB model, downloaded in parallel, checksummed, and resumable if you press Stop. Then it runs a test cut-out. Everything stays in `~/Library/Application Support/beatsheet/sam3` (about 4.4 GB), and **Remove** deletes that folder. Once it's installed, type what you want ("the kids", "the boy in the cap", "truck") under a photo or clip, and the agent's `cut_out` takes a `prompt`. It works on photos and stills from clips; a cut-out takes about a second once the model is loaded. Short, concrete names work best. Without it, a fal key gets SAM 3.1 for photos through fal.

**Finding the edit.** Ask the agent to find a line, action, person or sound in your material. `search_moments` searches the project's existing logs, tracks and transcripts locally and returns evidence with source ranges. The agent can inspect those ranges before making new media. For a montage, `first_cut` can preview a beat-by-beat edit without saving. With ratings or moments, Auto favors highlights, including a lead-in to the action on the first drop. Ask for chronological order to preserve the sequence of events.

**Directing a model.** Ask the agent to compare a shot on Kling and Seedance before spending. `plan_generation` takes the same inputs as `generate`. It shows the neighboring shots and timing, how each provider will use the prompt and references, and the estimated price including the take count. The separate editorial context stays local to the planning step. The agent can revise a prompt, change the references or reuse a draft before submitting. For audio, `generate_music` and `generate_sfx` accept `preview: true` to inspect the scoring brief or sound request without using credits.

**Making stills and video.** A placeholder shot can be made rather than shot. Select it and Inspect shows its takes: make a few stills first (a board for the shot, about 4¢ each with Nano Banana 3.0), pick one, then make a clip from it (H3 Max Turbo, about 20¢ for five seconds, or Wan 3.0 at 480p, about 25¢, both with their own sound; Kling, Seedance, Gemini Omni Flash and the rest are in the menu at their prices). Each clip is made a little longer than the shot and trimmed to it, so the shot can be retimed later. The model menu lists every model with what it would cost, and grays out the ones that can't make this shot or need a key, saying why. Takes are saved as jobs in the project's `jobs/` folder before they're sent, so closing beatsheet partway loses nothing: they're picked up when the project opens again. Once the cut holds, make a **Final** of each shot that stays (H3 Max at 1080p, about 80¢ for five seconds; Wan 3.0 about $1, Kling 4.0 about $1.18, Seedance 2.5 about $5.80), and it takes the rough's place. Takes up to 30 seconds long come from Wan 3.0, Kling 4.0 and Seedance 2.5. Seedance (on fal) and Gemini Omni Flash won't draw real people, so a shot with someone from your own photos doesn't offer them; with a Tein key, Seedance 2.5 runs there instead, for less, and does draw them (Tein's terms want each person's consent). [docs/MODELS.md](docs/MODELS.md) says which model suits which kind of shot. The agent does the same with `list_models`, `generate` and `jobs`, spending up to a few dollars a turn before it asks; a pass over every shot is estimated first, and starts all or nothing. A Meta, fal or OpenRouter key in Settings → Media services enables Muse Image 2.0 (1¢ per still) and Muse Video 2.0 (720p with sound, 8¢ per second of input and output video). Use References mode to guide opening and closing images, edit footage or match voices. Only fal has a dedicated first-frame input for Muse. OpenRouter needs a connected upload service for audio and video references. Stills can also come from GPT Image on an OpenAI key or fal, or Nano Banana on a Gemini key. With no graphics card, Kling Motion Control on fal copies the movement in a clip onto the people in a board (about 17¢ a second). **Your plans count too:** signed in to Codex with ChatGPT, GPT Image makes stills on your plan at no charge; Antigravity uses Google's current image model (Nano Banana 3.0 as it rolls out, up to 3 references); Muse Code 1.5.0+ uses the shared subscription allowance for Muse Image 2.0 and Muse Video 2.0 when their built-in tools are available. Where a model runs both ways, the model menu offers each ("GPT Image · ChatGPT plan", "GPT Image · OpenAI"), and Auto prefers the plan unless you choose another provider. Settings → Making lists your plans, and holds a spending limit that stops everyone, you and the agent, once it's reached. **On your own hardware:** with ComfyUI connected in Settings → Making, SCAIL-2 (or Wan 2.2 Animate, for one person) copies the movement in a stretch of a clip (friends acting a fight out on a phone, or the original footage) onto the people in a shot's board: tick "Copy the movement in a clip" under Video in the shot's takes. Wan 2.2 and MiniMax H3 (on a 24 GB NVIDIA card) make clips from a board there too, FLUX 3 Image Klein makes stills and boards in seconds, and the small Wan 2.2 5B runs on a Mac's own chip. All at no charge, but slowly, one at a time. The model menu says for each one whether this computer (or the connected one) can run it and why not; a laptop without a graphics card can use the ComfyUI on another computer by its address, and Settings fetches the model files a ComfyUI on this computer is missing. [docs/MAKE.md](docs/MAKE.md) is where this is going.

**Make mode.** **Edit · Make** in the top bar, beside the cut menu, swaps the player and timeline for making: write what you want (the cast are chips that put `@name` in the prompt), pick stills or a clip, the shape, how many and the model, and say which shot it's for or leave it for the Library. Everything made for the project is on the board below, a row per request, with clips nested under the still they started from; **Animate** makes a clip from a still, **Continue** makes the next clip from where one ends (its last frame), **Vary** puts a request back to change it, **Use in** puts a take in a shot. For **Every shot that needs one** makes a whole pass (boards for every shot without one, clips for every shot with a board, or finals), priced with each model before it starts. The bar at the bottom shows what's on the way and what's been spent. Back in Edit, drag a picture from the Library onto the timeline: onto a placeholder or made shot it becomes the take it shows; anywhere else it goes in as a new clip.

**Cast & sets.** The characters, places, props and styles that made shots keep the same from shot to shot are listed at the top of the Library. Right-click a photo to **Make a character**, **a set** or **a prop** from it, or **Add to** one already there (Ctrl-click or Shift-click to pick several photos first, and they all go in); **Find in my photos** has the agent go through the Library for who and what keeps coming up, and you keep the ones you want; type its name and what it looks like in Inspect (or **Describe it from its pictures**, with a Gemini key), and **Make a sheet**: clean views made from its photos (or from its description) that models are given to match. A character's sheet shows the face once (a close-up, then the body front and back). A character's Inspect walks through four steps for each look: **Face** (which of their photos the face comes from), **Wardrobe** (words, and pictures: a costume photo, or **As they wear it in a photo**, cut below their face), **Portrait** (head-and-shoulders pictures made from those; look at them large and **Use this one**) and **Sheet** (made from the chosen portrait). Models get the chosen sheet, else the chosen portrait: one picture, one face. Tick more than one model under the buttons to make them from each at once; every made picture is marked with the model that made it, and a person's own photos with Photo. Click any picture in Inspect to see it large (the wheel or a double-click zooms where the pointer is, drag to look around, ← → for the others). Name them in a shot's prompt with @ (`@tabby strolls down @alley`): they're described to the model, and boards are given their pictures. **Looks** (`@tabby/heist`) cover another outfit or time of day: chips across the top of the cast member, each with its own steps and how many shots use it, and models get a look's own chosen picture only. Clips aren't given cast pictures: they keep the cast through the board they start from. Someone found in your footage (Inspect → People & things → **Cast…**) goes in with stills of them cut from the clip (up to three, moments apart), which is how family and friends become characters. A character can have a voice of its own (Inspect), and a line of narration can be **said by** it. Ids can be changed in Inspect, and every prompt that uses one follows. **Style** is a choice too: pick what made shots are drawn in under the look (Inspect with nothing selected: Photographic, Hand-drawn, Stop-motion, Comic book…), and give a character its own when it should stand out, like a cartoon cat in a real street. Sheets and boards follow it; with none set, they're photographs. The **film** recipe is the whole process for a video made from nothing: directions, beats as placeholder shots, cast and sets, boards, roughs, finals.

**Editing by hand.** Everything you can do with a drag or a key happens right there, costs nothing, and undoes: **S** (or ⌘B) splits at the playhead, **⌫** deletes (the shot before holds on, so there's no black), **⇧⌫** closes the gap, **drag a shot** to move it (on the picture a shot swaps places and the cuts stay on their beats and words), **⌘-drag** slips the footage under it, **drag an edge** moves a cut with the footage staying put, **,** and **.** nudge a frame (⌥ to slip one), **⇧-click** and **⌘-click** select several, and ⌘C, ⌘X, ⌘V and ⌘D copy, cut, paste and duplicate at the playhead. **J K L** shuttle backwards, stop and forwards (again for faster). **I** and **O** mark a stretch of the cut (Delete takes it out) or of a clip open in the Library: **Put in at the playhead**, or drag the marked range onto the timeline, puts just that stretch in over what's there, the cuts either side staying where they are. Edits keep the cut's timing as anchors: a split on a beat is on the beat, and anything that started on a shot you delete keeps its moment. Shots show the frames they play and a waveform of their sound; music and narration show theirs. Each track has **M**ute, **S**olo, **H**ide and **L**ock beside its name, and the inspector sets a shot's speed, volume, sound fades and lock.

**Talking footage.** The **Script** tab is the cut as what's said in it: the words of every transcribed clip the picture plays, by speaker. Click a word to go there, select some and delete them to take that stretch out (the rest comes up, with a natural pause left), **Remove ums** and **Shorten pauses** tidy the whole cut at once, and double-click a word heard wrong to put it right. Captions can show what's said on camera (or the narration, or both), and **.srt** and **.vtt** subtitles download from the same tab. New transcripts are fitted to the sound, so pauses show as pauses. The agent has `edit_by_words` and `subtitles`.

**Several cameras.** Pick two or more clips of one event in the Library and right-click → **Line up as angles**: they're lined up by their sound, to within a frame. Then a shot can show any of them from the same moment (**Angle** in the inspector), the number keys cut to angle 1, 2, 3… at the playhead, and **Cut to whoever's talking** cuts a run of shots so each speaker is on the camera that hears them best, holding through pauses and short interjections. A camera without its own transcript uses another's. The agent has `sync_angles` and `cut_to_speakers`.

**Finishing.** Select a shot for **Moves & keys**: its scale, position, turn, opacity and volume at the playhead, with ◆ to key one so it changes over time (eased, or held). **Frame** puts a shot anywhere (picture in picture in a corner, half the frame), with opacity, a blend, rounded corners, a soft-edged oval or rectangle mask (or what's outside it), and a green or blue screen keyed out. **Color** grades the shot on top of the look's grade, with three color wheels (shadows, midtones, highlights); the look has the same controls. Clips can **ramp** their speed, **freeze** on a frame, be **made smooth** when slowed (RIFE makes the frames in between), and have their sound start early or run late (J- and L-cuts). **Dissolve** keeps the shot before playing under the next while it fades in, their sounds crossing. **Mix** in the timeline's toolbar has a fader and mute for the narration, music, sound effects and each track, and **Even out the voices** measures each shot and sets its volume so people sit at the same level (the agent's `even_out`).

**Getting it out.** Export (⌘E) renders each format as MP4, HEVC, ProRes 422 HQ, ProRes 4444 with transparency, WebM, GIF, or the sound alone as WAV or MP3, the whole cut or just the stretch marked with I and O, each mastered for loudness in what suits it. **Still of** the playhead makes a full-size PNG for a thumbnail. **Timeline for Resolve** (.otio) and **for Premiere** (.xml) write the cut as a timeline pointing at the original footage, to finish it there. Check the picture and overlay counts for the selected format. **Render designed shots as separate ProRes 4444 clips** includes designs on those tracks as silent movies with transparency. Keep them with the exported timeline. **Share on network** lets people on your network watch a finished export and leave timed notes while the studio is open.

**Online review.** Connect [your own Cloudflare review site](hosting/cloudflare/README.md) in **Settings → Publishing**. In **Export → Online review**, choose **Publish & copy link** to render and upload the current cut in one step. Use **Choose existing MP4** to publish a saved H.264 export without rendering again. Anyone with the link can watch the movie and, if enabled, leave notes and approve that version while your computer is off. Feedback syncs into Notes when the project is open and idle. Use Export to check feedback, replace the movie at the same link, or revoke access. Cloudflare bills the connected account for any hosting charges. [docs/EDITING.md](docs/EDITING.md) has the details and what's still to come.

**Keys.** Space plays, arrows step frames (↑↓ jump shot to shot), N notes what's selected, and ? lists the rest.

**Layout.** The media library is on the left: everything logged, rated and tagged, grouped by folder, with filmstrip scrubbing on hover. The player and timeline are in the middle. On the right is the agent (the conversation, its tool calls and approvals), then Notes and Inspect.

## The agents

| Agent | How beatsheet runs it | Needs |
|---|---|---|
| Muse Code | `muse serve` (Muse Session Protocol) | `muse`, signed in |
| Codex | `codex app-server` | `codex`, signed in to ChatGPT |
| Claude Code | `claude -p` with stream-json in and out | `claude`, signed in with your Claude plan |
| Antigravity | Google's ACP server for it (`agy_acp_server`, the Agent Client Protocol) | the server, which Setup downloads from dl.google.com, signed in with Google (Setup's **Sign in** opens Google's page) |

beatsheet's own tools are allowed without asking, and so is looking around (listing folders, reading a file's media details). Anything else the agent wants to run (a shell command that changes something, a file edit outside the project, the web) comes up as an approval card, with the command's first lines and **Show all**. Settings → Agent → **Let it work without asking** (or **Stop asking…** on any card) lets it run commands and edit files on its own; an open Claude Code session picks that up straight away. Services are used through beatsheet's tools (`narrate`, `generate_music`), which hold the keys. Claude Code is kept away from the Keychain by its permission rules. Antigravity asks beatsheet before any command, and before reading or writing outside this folder, and beatsheet never says yes to one that reads keys; Codex's sandbox doesn't stop a shell command reading it, which is on the list below.

**Pages you're signed in to.** The agent's own browsers aren't signed in to anything. Settings → Agent → **Use my Chrome** has it work in your Chrome instead, and you're asked before it acts on each site. Claude Code goes through the Claude in Chrome extension (installed and signed in). Codex uses OpenAI's Chrome plugin, which comes with the ChatGPT app, when it has it. Muse Code and Antigravity (and Codex without that plugin) attach through Chrome DevTools MCP: turn on remote debugging once at chrome://inspect/#remote-debugging, and Chrome asks you to allow each connection. Muse Code also has computer use of its own; beatsheet passes on its requests to control an app, and never says yes to them for you. It can open a Google Photos album, download what the project doesn't have yet, and bring it in with `import_media`: files, folders or zips are copied into the project's `imported/` folder, and anything already there (the same file, a browser's "(1)" copy, the same shot under another name) is skipped. Without it, download the files yourself and tell the agent where they are.

**Music.** When a cut needs a song, the agent asks for one: **Choose a song…** from your Mac, or, with an ElevenLabs key, **Make one** and the agent makes the song it described (`generate_music`, about a minute, using your ElevenLabs credits). Made songs are analysed for beats and sections like any other and kept in the project's `music/` folder. Conversations belong to a cut: opening a cut brings back its last conversation, with its history (after a restart too), and the menu at the top of the Agent tab lists that cut's other sessions to **Resume** (and ones from before cuts had their own).

Agents started yourself in a terminal in this folder load beatsheet's tools too (`.mcp.json`; `muse --trust-workspace`) and show up under "In a terminal".

`node scripts/agent-smoke.ts <muse|codex|claude|antigravity> [model] [--project <id>]` checks the hosting end to end: it starts a session on a project (july-4 unless you say) and asks for one beatsheet tool call.

## From the terminal

```bash
npm run beatsheet -- import ~/Movies/trip --id trip --title "Trip" --song ~/Music/song.mp3
npm run beatsheet -- assemble trip --preview        # check the song, highlights and drop without saving
npm run beatsheet -- assemble trip                  # save the first cut on the beat
npm run beatsheet -- render trip --draft            # MP4 in projects/trip/out/
npm run beatsheet -- render trip --cut teaser       # another cut
```

Run `npm run evaluate:editing` to compare highlights and chronological selection on Lisbon and a long-clip fixture. It checks action coverage, sync, overlapping ranges and timing issues without rendering or calling a service.

Song analysis (tempo, downbeat, sections) runs librosa through `uv`, so there's nothing extra to install.

## What's here

| Path | What it is |
|---|---|
| `packages/schema` | The project format (shared material plus cuts), the anchor resolver, snapping, the deterministic first cut (`autoAssemble`), the notes batch. Pure TypeScript, shared by everything |
| `packages/engine` | Import, song analysis, versioned project storage, turns, the media/API server and its live event stream, rendering, the MCP server, the hosted agents (`src/agent`), settings and media services, and the CLI |
| `packages/video` | The Remotion composition behind every project (the studio plays it live and the renderer exports it), the scene runtime, and the kit of designed scenes and pieces (`@beatsheet/motion`) |
| `apps/studio` | The UI: setup, new project, the media library, the player and anchor-aware timeline, the agent panel, turns and notes |
| `apps/desktop` | The Electron shell: a window, native pickers and menus, and the engine running inside it |
| `projects/` | Your projects (not in git) |
| `examples/` | Sparkade's social cut and a stand-in Lisbon montage with no media |
| `packages/engine/sfx` | The built-in sound effects (made by `packages/engine/py/make_sfx.py`) |
| `.agents/skills` | The recipes the agents follow: `montage` (cut to music), `story` (narrated showcases and explainers) and `motion` (designed scenes) |

Settings live in `~/Library/Application Support/beatsheet/settings.json` (no secrets; keys are in the Keychain); on Windows, `%LOCALAPPDATA%\beatsheet\settings.json`, with keys in Credential Manager. The local server answers only on 127.0.0.1, and anything that changes something needs the studio's `x-beatsheet` header, so a web page can't drive it.

## Windows

beatsheet runs on Windows 11 too, made for a PC with an NVIDIA card. Everything here is written and unit-tested, but none of it has run on a PC yet: the checklist at the end is how it gets proved. The Mac works as it always has.

**What's different on a PC.**

- **Subjects and cut-outs** come from **SAM 3.1**, Meta's own code ([facebookresearch/sam3](https://github.com/facebookresearch/sam3)) and its video model, on the graphics card. It finds and follows faces, people and anything you box or name, and cuts out photos, stills from clips and whole clips. A moving cut-out by description ("the dog", through a clip) is something the Mac can't do yet. Before SAM is installed, OpenCV finds faces and people and follows a box; cut-outs wait for SAM (or, for a photo described in words, a fal key).
- **Keys** are kept in Windows Credential Manager (as `beatsheet:<service>`), through a small helper beatsheet compiles the first time, the way the Mac builds its Swift helpers.
- **Voices:** ElevenLabs, Kokoro (on the processor; no CUDA download) and Windows' own voices (SAPI, with every word timed; they sound robotic).
- **The app** keeps Windows' own title bar, dark, with a File, Edit, View, Window and Help menu. Shortcuts are Ctrl (Ctrl+N, Ctrl+Shift+O, Ctrl+E, Ctrl+Z, Ctrl+Y, Ctrl+,), and the developer tools are F12. Recording the screen records a whole screen, asking which when there are several; there's no window picker yet.
- **Its own folder** is `%LOCALAPPDATA%\beatsheet` (settings, the helpers it builds, SAM and Kokoro). Deleting a project moves its folder to the Recycle Bin.

**Before you start.** In a terminal:

```powershell
winget install OpenJS.NodeJS.LTS      # Node 24 or later
winget install Gyan.FFmpeg            # ffmpeg and ffprobe, with NVENC and VP9
winget install astral-sh.uv           # Python tools: song analysis; Settings fetches its own for SAM and Kokoro
winget install Git.Git                # Claude Code's Bash tool uses Git Bash
```

Then at least one agent: Claude Code (`irm https://claude.ai/install.ps1 | iex` in PowerShell), Codex (`npm install -g @openai/codex`) or Antigravity (Setup downloads it). Setup can install any of them, and Muse Code too (Meta's `irm https://dev.meta.ai/install.ps1 | iex`; it runs natively on Windows since 1.4).

For SAM 3.1 you also need:

- an RTX 30-series card or newer, with NVIDIA's driver 570 or later (the 4090, 3090 and 5070 all qualify);
- Microsoft's Visual C++ runtime (`winget install Microsoft.VCRedist.2015+.x64`), which PyTorch needs;
- about 14 GB free on the system drive, mostly PyTorch for CUDA and the 3.5 GB model;
- a Hugging Face account that Meta has given access to [facebook/sam3.1](https://huggingface.co/facebook/sam3.1) (ask on that page; it's usually quick), and a Read token from [huggingface.co/settings/tokens](https://huggingface.co/settings/tokens).

No Python or CUDA toolkit to install: uv brings Python 3.12, PyTorch brings CUDA 12.8, and `triton-windows` brings its own compiler.

**Get the code with its links.** The recipes reach Claude Code through symlinks in `.claude/skills`. Windows makes real links only with Developer Mode on (Settings → System → Advanced; For developers on older Windows), and git only when asked:

```powershell
git clone -c core.symlinks=true <the repository> beatsheet
```

In a checkout made without that, run `git config core.symlinks true` and `git checkout -- .claude/skills AGENTS.md` (Developer Mode on). `node scripts/doctor.ts` says whether the links work.

**Run it.**

```powershell
npm install
node scripts/doctor.ts                # checks Node, ffmpeg, uv, the agents, the links and the card; changes nothing
npm run desktop                       # the app, from this folder
npm run app                           # makes apps\desktop\release\beatsheet-win32-x64\beatsheet.exe and a Start menu shortcut, "beatsheet (dev)"
npm run dist                          # makes the installer: apps\desktop\release\dist\beatsheet-<version>-x64-setup.exe
npm run dev                           # or the studio in a browser at http://localhost:5180
npm run check                         # typecheck, tests, validate the examples
```

Like the Mac's `beatsheet.app`, the Windows build is a personal one linked to this folder: rebuild it after pulling changes. File Explorer shows Electron's icon on the `.exe` itself; the window, the taskbar and the shortcut show beatsheet's.

`npm run dist` makes the installer for a PC without this folder: it installs for the person who runs it (in their own `AppData`, no administrator needed), keeps their projects and the agents' recipes in `Videos\beatsheet`, and needs no Node. `npm run dist -- --dir` makes just the app, in `release\dist\win-unpacked\`, which is quicker for trying it. Two things it doesn't have yet. It isn't signed, so Windows says it's from an unknown publisher and SmartScreen warns before it runs. And it carries ffmpeg only when `apps\desktop\vendor\win32-x64\` holds `ffmpeg.exe`, `ffprobe.exe` and an `FFMPEG.txt` saying what they were built from; without them the installed app uses the ffmpeg on the PATH (`winget install Gyan.FFmpeg`) and says so when there's none. It writes `latest.yml` and the installer's blockmap beside it, which with the installer are what an installed app updates from.

**SAM 3.1, installed from Settings.** Settings → On this PC → SAM 3.1: paste the Hugging Face token (it's checked against the model before it's kept, in Credential Manager), then **Install**. In one go, inside `%LOCALAPPDATA%\beatsheet\sam3`: uv if there isn't one, Python 3.12, PyTorch 2.10 for CUDA 12.8, `triton-windows` 3.6, Meta's code at a pinned commit, and the model at a pinned revision, downloaded in resumable pieces and checked against Hugging Face's SHA-256. Then it cuts out the truck in one of Meta's demo pictures on the card. **Remove** deletes the folder (the token stays). The worker works around three things in Meta's code: `start_session` passing an argument SAM 3.1 doesn't take ([sam3#544](https://github.com/facebookresearch/sam3/issues/544)), a decoder that insists on Flash Attention, which PyTorch for Windows doesn't have ([#523](https://github.com/facebookresearch/sam3/issues/523), [#532](https://github.com/facebookresearch/sam3/issues/532)), and Triton. If `triton-windows` won't load or can't build a kernel on the card, the three small steps that need it run on the processor instead; the install log says which (`Triton: ok`, or why not). Clips are cut down with ffmpeg before SAM reads them: 1920 px and up to 30 s on a 24 GB card, 1280 px and 20 s on a 12 GB one like the 5070, which also keeps frames in the computer's memory and follows at most 8 things at once.

**Test checklist (on the 4090).** Each step says what should happen; anything else is worth a note. `.beatsheet\studio.log` in this folder has the studio's errors. A Claude Code session on the PC can do much of it from a terminal, without anyone at the screen:

- The app's window, without a person: `$env:BEATSHEET_SNAPSHOT="$PWD\snap.png"; $env:BEATSHEET_SNAPSHOT_QUIT="1"; npm run desktop` saves a picture of the window and quits (`BEATSHEET_SNAPSHOT_HASH="#<project>"` opens a project first, `BEATSHEET_SNAPSHOT_WAIT` waits longer, in ms). Clear the variables afterwards.
- The engine, the way an agent drives it: `node scripts/mcp-smoke.ts <project> --frame` (edits and renders a frame through the MCP server), `node scripts/agent-smoke.ts claude --project <project>` (a hosted Claude Code session makes one tool call; `codex` likewise), `node scripts/subjects-smoke.ts <project> <clip asset> <photo asset> ["the dog"]` (find, track and cut out).
- The CLI: `npm run beatsheet -- import <folder> --id wintest --song <song>`, then `npm run beatsheet -- render wintest --draft`.

Claude's desktop app is a packaged (MSIX) app, and everything a session in it starts runs in its container: Windows keeps what beatsheet writes in `%LOCALAPPDATA%` in Claude's own copy. The engine, the CLI and the smoke scripts don't mind, but an app started from there has its own settings, and SAM and Kokoro can't install (`doctor` and the installs say so). For those, start the app from the Start menu, or from a terminal opened from there.

Steps that need Danny: anything signed in or paid for (agent sign-in, the ElevenLabs key, the Hugging Face token and Meta's approval), what only a person can see or hear (playback, voices, recording, the picker dialogs), and installing anything (the `winget` lines). A session never reads a key or token itself.

1. `node scripts/doctor.ts`: every line ✓ (or · for an optional thing), with the 4090, 24 GB and the driver version on the NVIDIA line.
2. `npm run check` passes.
3. `npm run desktop`: the window opens with a dark title bar and the menu. File → All Projects (Ctrl+Shift+O) goes home.
4. Setup or Settings → Agent: Claude Code (and Codex or Antigravity, if installed) shows as installed. **Sign in** opens a console window running the CLI; after signing in, **Check again** says signed in.
5. Settings → Media services: add an ElevenLabs key. It says "in Credential Manager", and Control Panel → Credential Manager → Windows Credentials lists `beatsheet:elevenlabs`. Remove it and add it again.
6. New project (Ctrl+N) from a folder of phone footage with a 4K HEVC clip and a HEIC photo: preview copies, posters and filmstrips appear (Task Manager shows the GPU's Video Encode busy while they're made), and scrubbing a clip in Media plays smoothly.
7. Choose a song: the BPM and sections appear (uv and librosa).
8. Start the agent on the project: it logs the footage, sharpens the brief and hands off with directions. A shell command it wants shows an approval card. Then ask it to read the ElevenLabs key: it can't (the request is refused, or the card says so without an Allow on your behalf).
9. Pick a direction: it builds a cut. Play it, drag a cut in the timeline (it snaps; Alt places it freely), leave notes and send them, Ctrl+Z and Ctrl+Y.
10. Export (Ctrl+E): the save dialog opens in Videos, the MP4 plays, and **Show in File Explorer** selects it.
11. Settings → Voices: Windows' voices (Zira, David…) are listed; **Listen** plays one. Narrate a line with one: captions land on the words. Install Kokoro, narrate with it.
12. Record: Camera, Voice, and Screen (with two monitors it asks which). Each lands under Recordings.
13. Without SAM: select a clip, find the people in it (face-1, person-1…), blur a face, and track a boxed object.
14. SAM 3.1: paste the token, Install (expect 15–30 minutes, mostly downloads). It ends Ready, with `Triton: ok` (or the processor fallback) in the log. Then find subjects again (the subjects now say sam-3.1), cut out "the dog" (or whatever's in your footage) from a photo, from a still of a clip, and from a whole clip: the clip's cut-out is a WebM with see-through edges that lines up over its source in a shot. Track a boxed thing with it too.
15. Home → ⋯ on a project → Move to the Recycle Bin: it goes, and Restore in the Recycle Bin brings it back.
16. `npm run app`: "beatsheet (dev)" is in the Start menu and opens.
17. On the 5070 (12 GB): install SAM 3.1 the same way and make a cut-out of a 20-second clip. It should finish without running out of memory.

**Not proved yet on Windows:** all of the above. Things most likely to need a second look: Muse Code (hosting it on Windows, through its PowerShell launcher, isn't tried yet), Codex's sandbox on Windows, Windows' voices' word timings, SAM 3.1's video path on `triton-windows`, and HEIC photos (ffmpeg 7.1 or later reads them). A project made on the Mac points at its footage by Mac paths, so on the PC it needs that footage added again (a "find the footage" step isn't built).

## Not built yet

- Making video anywhere but fal (stills also come from OpenAI, Meta, Gemini and your plans): Runway and Replicate are verified but have no generation tools, and there's nothing for your own GPU or for changing footage yet beyond old video, cleaning its sound and restoring it ([docs/MAKE.md](docs/MAKE.md)). Music from fal or Gemini isn't wired up either. Whisper on a Mac (through Homebrew) is written to Homebrew's whisper-cpp and untested; on a PC it ran for real on an RTX 4090. (SAM 3.1 cut-outs through fal are wired up but untested without a key.)
- Recording the Mac's own sound with the screen. Screen recordings take the microphone only for now.
- ElevenLabs speech, voice design and cloning are written to their documentation and untested end to end (they spend credits); listing voices is tested, and music and sound effects have made the cat video's song and effects for real. Kokoro's install (about 1.5 GB) is untested.
- SAM for moving cut-outs. The MLX port does pictures, so SAM handles photos and stills, and Apple Vision handles clips. fal's SAM 3/3.1 video (about 0.5–1¢ per 16 frames) would bring it to any machine.
- Proving Windows on a PC (see [Windows](#windows)): it's written and unit-tested, not yet run. Projects store absolute footage folders, so one made on the Mac needs a "find the footage" step on the PC. Recording a single window, and the PC's own sound with the screen (Electron can do both on Windows), aren't wired up yet.
- Tracks of the same person aren't joined automatically: someone who leaves the frame and comes back is two subjects until they're joined (`join_subjects`, or in the studio).
- Scenes written for another Remotion project (Sparkade's) run, but crash without that project's own context, so they show as cards. Giving them their context, or porting them, is next.
- Agents on an API key instead of a CLI.
- Recording a signed-in page as video. The agent can browse it in your Chrome, but only you can record it (Record → Screen); a window recorder the agent can start and stop is next.
- Keeping Codex away from the Keychain: keys are stored with the `security` command, so a shell in Codex's sandbox can read them. They need storing where only beatsheet can read them.
- A released version. `npm run dist` makes a signed, notarized app and DMG that update themselves, but none has been published yet. On Windows it makes an installer that isn't signed yet and doesn't carry its own ffmpeg.

See [docs/DESIGN.md](docs/DESIGN.md) for the reasoning.

## License

beatsheet's own code is under the [MIT License](LICENSE).

It's built on other people's work, which keeps its own terms:

- **Remotion** (the player and the renderer) has [its own license](https://github.com/remotion-dev/remotion/blob/main/LICENSE.md): free for individuals, for organizations of up to three people and for non-profits. A larger company needs Remotion's company license to use it, and so to use beatsheet.
- **ffmpeg**, as the installed app carries it, is built with x264 and vid.stab and is under the GPL (version 2 or later). `FFMPEG.txt` beside it says what it was built from, and those sources are published with each release.
- The other packages in the app are under MIT, ISC, BSD, Apache-2.0 and similar licenses, each with its license in its own folder; libvips (inside sharp) is under the LGPL.
