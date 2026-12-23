# Editing by hand

beatsheet's cuts are timed by anchors (a word, a beat, a bar, a moment in a clip), not timecodes, so the agent can recut them when the narration or the music changes. Editing by hand keeps that: every drag and key in the studio is an edit to `project.json` that writes anchors, made by the schema's own operations, so the agent and the studio edit the same way and both undo.

## Brand kits

1. Open **Brand** in the top bar. Start with the current look or choose **From a website or brief**. **Preview site style** reads a public page’s visible colours and typography into an editable draft. For a guidelines document or a description, **Draft request** puts a message in the agent composer for you to review and send.
2. Add original logos and font files under **Logos** and **Typography**. Use light artwork on dark backgrounds and dark artwork on light backgrounds. The editor accepts SVG, PNG, JPEG and WebP artwork, plus WOFF, WOFF2, TTF and OTF fonts. Include the font files you want to travel with the kit. Website suggestions alone cannot supply these files.
3. Choose a graphic, edit the sample text and play the motion in both shapes. **Apply to project** changes the identity for all cuts. The existing footage grade, lighting and cinematography stay in the project’s Look. Removing the kit restores that Look.
4. Set the playhead, choose an opener, lower third, callout, statistic, end card or saved graphic and click **Insert at playhead**. On an empty cut the first graphic supplies the picture. On an existing cut the graphic plays over it. Choose a duration that fits in every format. A signature sound follows new openers and end cards as a separate cue when the sound stage is unlocked.
5. Select a designed shot in **Inspect** and choose **Save as brand graphic**. Check the fields you want to edit on each insertion. Each inserted shot keeps its own copy, timing and editable values. For portable custom scenes, pass asset ids through props and import helper files directly. A scene that reads a file at runtime or hardcodes an asset id may need to be adapted before sharing.
6. **Save to library** publishes a kit for other projects. Pick it in **New project** or under **Brand → Shared library**. **Other projects** makes an independent copy. Shared library imports keep a local copy with an optional link. **Update library** publishes changes, **Review shared kit** previews them, and **Pull shared version** replaces the local kit. **Unlink** keeps your files. Deleting a library entry leaves existing projects intact.

## Blender show kits

A show kit collects rendered scenes for a series. Each insertion is an ordinary designed shot. The camera move and its screen travel together when you move the shot. Use the project's **Brand** kit alongside it for editable titles, colours, logos and sound.

1. Open **Show kits** in the top bar. In **Side A**, preview **Turntable arc** or **Record sleeve**. Use the sample screen or choose a project image or recording. Set **Start at** to trim the recording. Its picture fills the display, cropping the edges if necessary. The recording plays silently.
2. Preview each cut format. The player uses the closest camera aspect ratio. The device scenes fit inside the frame and the vinyl wipe fills it. Side A includes separate 16:9 and 9:16 renders. Choose **Insert at playhead**. A scene on an empty cut supplies the picture. Inside a cut the scene plays over the footage and needs room in every format. Place a device scene at the very end to extend a cut timed by its picture shots.
3. To cover a cut, move the playhead to the join. Choose **Vinyl wipe**, select **cover** next to the playhead time and insert. The wipe starts 0.4 seconds before the join. The picture changes while the record fills the frame. **Turntable arc** also lets you align the moment the camera settles.
4. Select the shot in **Inspect** to change its screen or choose **Save to show kit**. Give a new kit a name and art direction or add the scene to an existing personal kit. Assign a role such as opener, demo, transition or closer. A saved scene keeps its duration, render files, camera tracking, events and any packed Blender source. The replaceable screen, its trim and the original timeline anchors stay in the project. Anything already baked into the render or embedded in the Blender file travels with it.
5. Open **Show kits** in another project, choose the personal kit and supply its new screen. Each project keeps a local copy. Editing a placement leaves the library and earlier episodes alone.

For original 3D work, configure Blender under **Settings → Making**. **Draft a Blender scene** opens an editable request in the Agent tab. Describe the movement, any replaceable display, camera formats and the moment that should hit the beat. Review the draft before sending. Ask for a single-frame proof first and a packed source with the final render if you want to change cameras, lighting or materials later. Find rendered assets under **Show kits → Project renders**. The agent can pair matching camera renders into a single shot and place several scenes on different anchors in one edit.

A replaceable display is one flat, front-facing rectangle. Keep it visible throughout the shot. A hand passing in front of the display needs a separate foreground layer. The display compositing step cannot infer occlusion from a finished render.

## What each edit does to the timing

- **Split** (S, ⌘B) puts the new cut on what's at the playhead: the word or beat it's on (within half a frame), else the nearest word, beat or bar plus an offset. The second piece carries on from the same frame of its footage and keeps the shot's end. Anything that started on the shot's end now starts on the second piece's end. A move through the shot (a push in) is split where the picture is at the cut.
- **Delete** (⌫) on the picture: the shot before holds on through the time the deleted one had, so there's no black. On an overlay or text track the time is left empty. Anything that started on the deleted shot keeps its moment, re-anchored (`anchorAt`); a note on it moves to the stretch of the cut it covered.
- **Delete and close the gap** (⇧⌫, "ripple"): what's placed by time after it moves up by its length, and a shot that simply followed the one before comes straight after. What's on a word or a beat stays with it, because the narration or the music sets the timing there; on a cut timed by its shots (each with a length), rippling closes the gap as it would anywhere.
- **Move** a picture shot and it takes the place of the shot where it's dropped, the ones between shifting by one: on a cut timed by words or beats the cuts stay where they are and the footage is reordered; on a cut where each shot has a length, shots move with their lengths. A clip that landed a moment on a beat (`sync`) plays from where it did instead. Overlays and titles move freely, keeping their length.
- **Drag an edge** to move a cut: the footage stays where it was in the cut (its in-point moves with the cut), and the shot before, if it ran up to this one, still does. Dragging a shot's end when it runs until the next shot starts moves the next shot's start.
- **Slip** (⌘-drag, ⌥, and ⌥.) slides the footage under a shot; a clip landed on a moment keeps landing, on a point that far along.
- **Overwrite** (Put in at the playhead, a marked range dragged onto the timeline, paste): splits what's there at both ends and replaces the middle, so the cuts either side keep their timing.

The operations are in `packages/schema/src/edit.ts`, tested in `packages/schema/test/edit.test.ts`.

## Restoring dialogue

For thin, distant or muffled voices, install **NVIDIA RE-USE** in **Settings → Restoring**. The download is about 84–97 MB. Beatsheet tests a short, noisy speech recording on Apple silicon with Metal or on Windows with Vulkan. It can use the CPU if the graphics check fails. Intel Macs use the CPU. CPU processing can take considerably longer than the recording.

1. Select the source clip in **Inspect → Sound**. Choose **NVIDIA RE-USE** and start with **Light** (75% restored voice, 25% original sound). **Full** uses only the restored voice. The slider lets you choose any blend.
2. If you transcribe first, Beatsheet keeps the original sound between lines. To keep background music under the dialogue too, install Demucs and select **Keep music & ambience**.
3. Click **Restore speech**. Compare **As recorded** with **Cleaned** on a section where people interrupt each other. RE-USE can suppress a second speaker, so Auto never selects it. **Clean it differently…** lets you adjust the blend and apply it again using the cached voice. **Use its own sound** returns to the recording.

The change applies to the source asset across cuts. The original file stays intact. Beatsheet runs [NVIDIA NemotronLabs RE-USE](https://huggingface.co/nvidia/NVIDIA-NemotronLabs-RE-USE) locally using [audio.cpp](https://github.com/0xShug0/audio.cpp) and its [full-precision model](https://huggingface.co/audio-cpp/RE-USE-GGUF). An agent can request the same result with `clean_sound` using `with: "reuse"` and `strength: 0.75`.

## Talking footage, several cameras, finishing, exports

- **Script** (`script.ts`): a word said across a cut belongs to the shot that plays its middle. Deleting words takes out from halfway through the pause before them to halfway through the pause after. New transcripts are fitted to the sound (`fitWordsToSound`): whisper.cpp stretches a word over the pause after it and starts the next one late.
- **Angles** (`multicam.ts`, engine `multicam.ts`): recordings are lined up by cross-correlating their loudness envelopes (500 a second, slow swells taken out), so they need sound in common; a match under 1.5 times the next best is left out. Each speaker's camera is the one that hears them loudest relative to how loud it hears everyone.
- **Keys and layout** (`keys.ts`, the renderer's `Placed`): keys are in seconds into the shot, so they move with it. A layout's box is a fraction of the frame; a mask's box is a fraction of the shot's box.
- **Stem separation & pitch-preserving audio** (`demucs.ts`, `audio.ts`): Demucs (`htdemucs`, MIT) splits clips or songs into 2 or 4 stems so `clean_sound(keepMusic: true)` and `shift_audio(keepMusic: true)` touch only vocals while leaving music and ambience intact. Rubber Band CLI (`--fine --formant`, with ffmpeg fallback) handles semitone pitch shifting (`-12..+12`) and pitch-preserving speed shifts.
- **Exports** (`exports.ts`, engine `render.ts`, `share.ts`): every file with sound is mastered to −14 LUFS. Timeline files point at the original footage.
- **Designed shots in a timeline.** The studio's export dialog shows how many picture and overlay clips have source references. The counts use the project file and cannot verify whether a disk is connected. To include visible coded and text shots on these tracks, tick **Render designed shots as separate ProRes 4444 clips**, or set `bake: true` on the agent's `render` call with `timeline: "otio"` or `"xml"`. This takes extra time and disk space. Each export creates a new `out/timeline-…/` folder with the timeline and separate silent movies with transparency. Keep the folder together and relink media if you move it. The session still needs the original footage, music and narration.

## Gaps

- **Playing backwards** (J) is slow with video in it: the player seeks each frame.
- **A split coded scene** starts its animation again in the second piece.
- **Undoing a corrected word** brings back the old transcript version's date, not the old word (the transcript file changed). Transcripts made before this don't have their words fitted to the sound; transcribe again to fit them.
- **Speed ramps** play as eight steady stretches. Moments, words and subjects in a ramped shot are placed as if its speed were steady.
- **Reversing a clip**, **EQ and compression**, **LUTs**, **scopes** and **matching one shot's color to another's** aren't here yet.
- **The chroma key** is a color-difference key for green and blue screens, with a spill control; it has no edge refinement, and other colors can't be keyed.
- **Timeline files** carry the footage, its timing and speed. For a picture or overlay shot without a linked or rendered file, OTIO writes a named gap and XML skips it. Both omit separate text tracks, captions, sound effects and transitions. Rendered designs include their placement and grade as pixels. Original footage still needs its framing, effects, keyframes and mix recreated in the receiving editor.
- **Review links** on the local network require an open studio and may prompt for Windows firewall access. [Online review](../hosting/cloudflare/README.md) uses a connected hosting provider. **Publish & copy link** renders the current cut or marked stretch into a temporary H.264 MP4 and uploads it. **Choose existing MP4** uses a saved H.264 file as-is. For an excerpt, set **Start in cut** to its starting time in seconds so notes line up. Only the current revision plays. Notes are attached to the reviewed revision at its original time. The editor’s replies and resolutions stay local.
