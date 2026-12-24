---
name: story
description: Make a narrated video in beatsheet. A product or project showcase, a launch, an explainer, a how-it's-made, a build log, a recap told in voiceover, a promo for social. Use when the brief wants to show or explain something rather than set footage to music, when the person asks for a script, narration or voiceover, or when a cut's recipe is "story".
---

# Story recipe

A story video is written before it's cut. The voiceover carries it, and every line gets a picture worth looking at: footage that proves it's real, or a designed scene that explains it (the `motion` skill).

For a film that answers one question about how something works, rather than showing off a project, read the motion skill's `vibes/explainer.md` too. It sets out the choices to make, with cases of what worked.

What separates a great one from an edit anyone could do in 20 minutes:

- **An idea, not a sequence.** One line that makes someone stop scrolling ("This camera can't take a normal photo."), then everything serves it.
- **The project's own material.** Read everything the references point at:
  - the repo: README, build guide, parts list, CAD files, UI code, config;
  - the site, the galleries, the posts.

  Real names, numbers, dates, quotes, screenshots and photos make it specific, and specific is what makes it good. An exploded view of the product's real CAD with each part labelled beats any stock shot. A stat counting up to the real number beats an adjective.
- **Designed scenes between the footage,** often half the shots: kinetic type on the hook, cards for a timeline, a before/after for a transformation, labelled parts for "what's inside", a phone showing the site. The ones that carry the video are written for this project, not taken from the kit.
- **A design system and a motif.** The project's colours and type everywhere (`/look`: the brand's, or for a personal story one from its footage and the occasion), and one recurring visual idea that comes from the subject itself (a camera's viewfinder, a printer's bed, a terminal; a postcard for a trip) tying the scenes together. The `motion` skill shows how.
- **Everything lands on something.** Pictures change on the line's turn, labels on the word that names them, cuts on bars, and a sound on every hit.

## Turn 1: a new story project (or a new story cut)

1. `get_project`. If the footage isn't logged, log it as the montage recipe does.
2. **Research.** Read the references properly:
   - **Folders:** READMEs, docs, the parts list and build guide, CAD, product copy, UI and copy in the code, data files.
   - **Links:** fetch them, and `capture_page` anything you might show (phone width by default; `fullPage` for a scroll).

   Keep a list of facts (with numbers), names, dates, quotes, before/after pairs, and the single most surprising thing about the project.
3. **The design system.** Set `/look` from the brand: colours from the site's CSS (paper, ink, accent, and any others), the display font and how heavy its headings are (`fonts.displayWeight`; any font installed on this computer works by name, any Google font through `add_font`, and a Google font is the one that looks the same on a Mac and a PC), a grade for the footage (`/look/grade`) and a little grain if it suits. Without a brand (a family story, a trip), make the look from the footage and the occasion (`palette`), and when the person hasn't said what feel they want, show 2–3 with `preview_looks` and let them pick (the `motion` skill). Decide the motif and the motion character, and write them as `DESIGN.md` with `write_scene` (the `motion` skill). Fill in `/brief/goal` if it's blank.
4. **Directions.** `hand_off` with kind `choose`: 2–3 concepts that differ in angle, not just pace. Typical angles: the result first; the build story; the problem it solves; the people using it. For each:
   - a label like `Results first · 60s · narrated`;
   - the hook line, and the arc in a sentence or two;
   - `assets`: key frames that sketch it.

## Building it

1. **Design backwards + numbered storyboard gate (`BEATS.md`).** Lock the final CTA / end card first (zero drift in the last 1–1.5s), then plan 10–16 beats for 60–90 s in a numbered table (`# | Time / Anchor | VO / Text | Visual & Motion | → Transition into Next`) so transitions use shape-morphs or earned cuts instead of generic cross-dissolves. The usual arc:
   - the **hook** in the first 2 s, a promise or a surprise;
   - the **title or payoff** early, within the first ~10%;
   - **how it works**;
   - **what's inside or how it was made**;
   - the **proof** (real use, people, numbers);
   - the **call to action**;
   - a tagline over the end card.

   Save it with `write_scene` as `BEATS.md` (beside the scenes) so the person, and you on the next turn, can read the plan.
2. **Script.**
   - Short spoken lines, one thought each, about 2.5 words a second.
   - Concrete nouns and real numbers. Say it out loud in your head and cut what doesn't earn its place.
   - Spell out numbers and names in `tts` ("five thousand milliamp-hour"). With ElevenLabs `eleven_v4`, you may add at most one bracketed delivery tag per clause in `tts` (`[warm]`, `[curious]`, `[laughs softly]`, `[whispers]`) — beatsheet automatically strips `[tags]` from captions and word alignment.
3. **Voice.** `narrate` the lines, in the person's default voice unless they asked for another (or design a custom voice with `design_voice`).
4. **Music.**
   - `set_song` if they gave one. Otherwise, if they asked, `generate_music` with `fromCut: true` so beatsheet feeds the cut's resolved shot timestamps, intents, and pacing directly into the scoring brief (instrumental, matching visual pulse cadence, sitting 8–10 dB under voice/SFX).
   - Then `fit_music`, so the song's own ending lands on the last frame.
   - It dips under the voice by itself (`/music/duck` to change how much).
5. **Pictures.** For each beat, a shot:
   - **Footage:** a clip with `content.motion` or a `reframe`.
   - **Designed:** for the hook, the reveal, the payoff and the end card, a scene written for this project with `write_scene`, in its design system (exporting pure `events(props, duration, ctx)` for exact audio sync — see `motion/pitfalls.md`); `kit:…` for the quick ones.
   - Start shots on words (`{"kind":"word","line":"how","word":"transforms"}`) so the picture turns with the sentence.
   - Each designed scene carries one idea, its parts timed to words.
   - Vary them: never three of the same kind in a row.
6. **Captions.** `/captions` `{}`. Set `captions: false` on shots whose type already says the words.
7. **Sound (envelope-aligned & tasteful).** Call `search_sfx` to find the exact sound from beatsheet's 327 built-in CC0 studio sounds & 7 seamless ambient beds plus any local SFX folders configured in Settings → Sounds (`import_sfx` copies local picks in with computed `audioMarkers`). Built-in sounds are 48 kHz lossless FLAC calibrated on one loudness scale with curated `syncAt` (`align: "sync"`) and acoustic `onset`/`peak`/`tailEnd` markers (`align: "peak"` or `"end"`), so bind cues to `scene-event` or `word` anchors (respecting each sound's `underVoiceoverDb` hint under speech):
   - **Whooshes (`whoosh`, `whoosh-soft`) ONLY for real physical motion** (pans, swipes, flying objects) with `align: "peak"` — never slap loud whooshes on static hard cuts;
   - **Cuts, morphs & UI locks:** subtle `ui-pop-soft`, `marimba-click`, `pop`, `tick`, `suction` (`align: "peak"`), or `sub-hit` — vary `pitch` (`0.94–1.18`) and `gain` across staggered items so lists feel musical, never robotic;
   - **Reveals & transitions:** `riser` with `align: "end"` leading cleanly into `impact` or `sub-hit` on the exact reveal frame;
   - **Ambient beds:** layer a quiet looping `type: "bed"` (`bed-room-tone`, `bed-pad-warm`, `bed-rain-soft`, `bed-cafe`, etc. — legacy aliases `air-bed` / `pad-warm` also work; `gain: 0.12–0.25`, with `fadeIn`/`fadeOut` and `env` dips) underneath sparse motion sections;
   - Avoid cliché cash-register dings or long mechanical typing loops on sleek SaaS brands. Use `generate_sfx` only for bespoke sounds not found via `search_sfx`.
8. **Check.**
   - `frame` each designed scene: before, mid-move and settled. Critique each hero scene against the `motion` skill's checklist and revise it at least once.
   - `review_cut` the whole thing, and fix the holds, the uncropped footage, the silences, anything cut off (pass `from`/`to` or `shots` for a quick check after a targeted polish). If your runtime can read video files, watch the preview MP4 `review_cut` saves (with sound) to check pacing, audio mix, ducking, SFX timing and motion directly.
   - In its design pass, critique the designed shots as a design lead would and fix the three weakest things. If you can start a subagent, have it do that critique cold, with `frame` (or the saved preview MP4 and design sheet from `review_cut`) and the brand's references.
   - `review_cut` again until it's clean.
9. **Hand off** with kind `review`: what you made, the choices worth a second opinion, and what to judge.

## Talking footage

When the story is told by people on camera (an interview, a vlog, a how-to) rather than by narration, the footage's own words are the spine. Transcribe the clips (with who's speaking when there's more than one person), then read the cut with `edit_by_words` and nothing else: it lists what's said, by speaker, with times. Take out what doesn't serve the story by phrase (`remove`), then `fillers: true` and `pauses` to tighten it; keep a breath before a punchline. With several cameras on one event, `sync_angles` lines them up and `cut_to_speakers` puts whoever's talking on screen; then cut away to b-roll over the words with clips on an overlay track. `even_out` sets the shots to one level. Captions of what's said on camera: `captions: { source: "footage" }`; `subtitles` writes the .srt.

## Before you hand off: the taste check

- Would the first 2 seconds make you stop scrolling?
- Is there a moment that makes someone say "oh, cool"? (the model coming apart, the transformation, the number)
- Does every line have a picture that shows something, not one that repeats what's said?
- Does something change every second or so, with nothing still for 2 s?
- Is type big and short (about six words at once, captions aside), with one highlight colour?
- Do the designed scenes look like this brand's, built around something from the product, or like a template? Would a motion designer be happy to put their name on them?
- Is it real throughout and above-board: verified claims/numbers from real sources, real screenshots scrubbed of private emails/API keys/personal info, commercial-safe fonts/music/models, strangers' faces blurred?
- Does it end on a clear call to action and the brand, held completely still for the final 1–1.5s and centered on its visible bounding box?

## Notes from the person

`get_batch`, make each change, `frame` or `review_cut` it, `resolve_note` with a line saying what changed, then `hand_off` for another review. Keep the look and the motif consistent as things change.
