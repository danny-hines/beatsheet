---
name: motion
description: Design and build scenes in beatsheet, the shots that aren't footage. Kinetic type, title cards, stats that count up, before/after splits, photo walls, a phone showing the real site, labelled callouts, an exploded 3D model of the product from its own CAD files. Use when a cut needs designed shots, when writing a scene with write_scene, or when using the kit (kit:Title, kit:Callouts…).
---

# Designing scenes

Footage proves something is real; designed scenes explain it and make it memorable. The ones that make people stop are unmistakably *this* project's: its brand, its product's real parts and numbers, one visual idea that comes from what it is, finished with the restraint of a good motion designer. Scenes assembled from stock pieces in a stock style look like every other generated video, however well they move.

## First, the vibe

Before the design system, decide what kind of film this is. A vibe has the few things any film of that kind has to do, the choices to make with what might decide each, and the pieces that tend to suit it. It isn't a recipe: two good films in one vibe can have nothing else in common. `search_ingredients` lists the vibes, and `vibe: "<id>"` gives one in full.

- **Polished product demo** (`product-demo`): software, apps, launches, website heroes. [vibes/product-demo.md](vibes/product-demo.md).
- **Social short** (`social-short`): Reels, TikTok and Shorts about something somebody made, sells or loves. [vibes/social-short.md](vibes/social-short.md).
- **Explainer** (`explainer`): how something works, science, maths, one idea taught with a narrator. [vibes/explainer.md](vibes/explainer.md).
- **Title sequence** (`title-sequence`): the opening of a film, a series or an episode, credits, a title that needs more than a card. [vibes/title-sequence.md](vibes/title-sequence.md).
- **Anything else:** no vibe is written for it yet, so work from the design system below. `search_ingredients` still says what each transition and piece is for and what to avoid it for.

[cases/](cases/README.md) has films that worked, each with what was tried on the way. Read the nearest one for its reasons, and don't remake it.

When a brief sits between two, pick one: half of each is neither. Give every piece you take a reason. Two or three kinds of transition carry a whole video.

## Then, a design system for this project

Before any scene, decide how this video looks, from the project's own material, the way a designer starts a brand film. It starts with the look (`/look`), which titles, captions, scenes and the footage's grade all draw with:

- **Colour and type.**
  - **With a brand:** from the brand itself: the site's CSS (its custom properties, its heading and button styles), the logo, the product, and the fonts the site really uses.
  - **For personal footage** (a family beach trip, a wedding, a birthday): from the footage and the occasion. `palette` reads the footage's colours (the misty greys and driftwood of a Pacific beach, the turquoise and white of a Greek one) and suggests paper, ink and accents from them. Shift them to the mood: warmer, softer, bolder.
  - **Type that suits the mood:** rounded and friendly, handwritten, a travel journal's typewriter, an elegant serif, a clean modern sans. Set `fonts.displayWeight` for how heavy the headings are, and `fonts.caps: false` for a script or handwritten face. The computer's own fonts need nothing, but only draw on that kind of computer. On a Mac: Avenir Next, Futura, Gill Sans, Optima, Didot, Baskerville, Hoefler Text, American Typewriter, Rockwell, Marker Felt, Noteworthy, Snell Roundhand. On Windows: Segoe UI, Bahnschrift, Georgia, Cambria, Constantia, Corbel, Candara, Sitka, Gabriola, Ink Free, Segoe Print, Segoe Script. Any Google font comes in with `add_font` and draws the same everywhere, so prefer one for a project that moves between a Mac and a PC.
- **A grade.** `/look/grade` colours all the footage the same way: sunny and warm for a beach day (`warmth` 0.3, `saturation` 1.1), soft and nostalgic (`fade` 0.3, `saturation` 0.85), crisp and cool for a winter morning. Keep it subtle: people should still look like themselves. Add `grain` for film.
- **A motif.** One visual idea that recurs and couldn't belong to anything else:
  - from the product: the viewfinder of a camera, the bed and nozzle of a 3D printer, the terminal of a CLI tool, the receipt of a payments app;
  - from what's in the footage: a postcard and its stamp for a trip, the horizon line of the sea, a film strip, the page of a scrapbook.
- **A motion character.** Precise and technical, warm and soft, loud and punchy, slow and floaty for a lazy beach day. It decides the easing, the speed, and whether anything ever shakes.
- **What to leave out.** Glitches in a calm brand or a family video, paper texture in a sleek one, bounce in a serious one.

**Let the person pick the vibe when it's theirs to pick.** A brand's look is decided by the brand, and a person who has said what they're after ("relaxing beach vibes") has decided theirs. Otherwise:
1. Make 2–3 looks that fit the footage and differ in feel: say, misty and calm, golden and nostalgic, bright and playful.
2. Show them with `preview_looks`, which draws each on the project's own footage.
3. Offer them in a `choose` hand-off, each option's `image` set to its preview. When you're already asking something else (the directions for the cut), add the looks as a second question on the same card (`questions`).
4. Set the one they pick with `edit_project` on `/look`, with its `name` and a `note` on where it comes from and how it should feel.

Write the design system down as `DESIGN.md` with `write_scene` (a few lines on each), next to the scenes. Then build the few pieces every scene shares in that style, in a file of their own (`scenes/ui.tsx`): the background, the title treatment, the callout, the card. A video looks designed because it's a consistent system, not a collection of effects.

## Hero moments are written for this project

The few moments that carry the video (the hook, the reveal, the "what's inside", the payoff, the end card) get scenes written for this project with `write_scene`, from its real parts, numbers, screens and photos, in its design system.

A vibe's own pieces (`kit:Type`, `kit:Device`, the stages and the transitions that move both shots) are made to carry a video of that kind, with the project's own words and screens in them. Write a scene when the idea needs something they don't do.

The rest of the kit (`kit:…`) is for quick utility shots (a simple stat, a quote, a phone showing the site) and for sketching an idea before writing the real one. Its pieces take the project's look, but its layouts are the same in every project: if most designed shots are kit scenes, the video looks like every other beatsheet video, and `review_cut` says so.

## Designing one scene

Read [pitfalls.md](pitfalls.md) before coding a SaaS/product/brand motion sequence: it covers **Shape-Morph transitions** over cross-dissolves, monotonic camera curves, "fast then slow for longer", zero end-card drift + visible-bbox logo centering, restrained SaaS typography, envelope-aligned SFX, and common rendering pitfalls.

1. **Design backwards from the ending:** lock the final brand/CTA end card first (completely still for the last 1.0–1.5s, centered by visible ink bbox), then design the hook and middle beats so everything builds inevitably toward it.
2. **Numbered storyboard gate (in `BEATS.md`):** before writing complex TSX, sketch a compact table (`# | Anchor | VO / Text | Visual & Motion | → Transition into Next`) so transitions are planned rather than patched with cross-dissolves.
3. **The one idea,** in a sentence: what should someone understand or feel here? Think of three ways to show it and pick the one that could belong *only* to this project.
4. **Build it** in the design system: background, picture, a few words of type, then details. Export pure **`events(props, duration, ctx)`** (or `<Export>Events`, one per scene, when a file holds several) returning `{ name, t }[]` derived from your scene's exact timing constants (`ctx` has the shot's `start`, and the same `words`, `beats` and `word("clockwise")` that `useScene()` gives, so sounds follow a line that's read again) so `/sfx` cues can bind via `{ "kind": "scene-event", "shot": "<id>", "event": "<name>" }` (never break sync when re-timing!).
5. **Look at it** with `frame` at four moments: before anything lands, mid-move, just settled, and the last frame.
6. **Critique it** against the checklist below and the Above-Board check in [pitfalls.md](pitfalls.md), and fix the weakest thing at least once for every hero scene.

## What good looks like

- **Specific.** Real names, numbers, geometry, screens and photos from the project. If the scene could advertise any product, start again.
- **Hierarchy.** One focal point per frame and a clear order to read things in. Type in two or three sizes, with big contrast between them; about six words on screen at once, captions aside.
- **Space.** Generous margins (about 80u from the edges), things aligned to a grid, nothing cramped. In a vertical frame, keep the bottom fifth clear for captions and the app's buttons.
- **Colour.** The look's palette, with one highlight colour used sparingly.
- **Motion with a reason.** Each thing arrives on the word or beat that names it, eased to suit the brand. Related things stagger. Movement settles before the next idea arrives. At most one or two hard hits (a slam, a shake, a flash) in the whole video, where they're earned.
- **Finish.** The details that make it feel made: lines that draw on (an SVG path animating `strokeDashoffset`), a pulse ring on an anchor point, leader lines that elbow neatly to their labels, soft light and shadow on 3D, a little texture or grain, tabular figures for numbers that count.
- **Restraint.** If an effect doesn't serve the idea, leave it out.

## Two ways to make one

- **Your own scene,** for anything that matters. `write_scene` with a React component (TSX); the shot is `"component": "scenes/<File>.tsx#<Export>"` with `props`. It compiles as you write it, and errors come straight back. Look at it with `frame`.
- **From the kit, no code,** for quick utility shots. A coded shot with `"component": "kit:<Name>"` and props: `kit:Title`, `kit:Words` (kinetic type), `kit:Stat`, `kit:Cards`, `kit:Quote`, `kit:Code`, `kit:Split` (before/after), `kit:Grid` (photo wall), `kit:Polaroids`, `kit:Phone`, `kit:Callouts`, `kit:Media`, `kit:Previs` (3D camera blockout with 26 camera moves, 5 looks & 6 coarse sets), `kit:ClayHead` (ARKit 52-blendshape neutral clay face rig), and overlays (`kit:Viewfinder`, `kit:Flash`, `kit:Stamp`, `kit:ScanLine`) for a track above a picture. `list_kit` has every prop. Your own scenes can use the same pieces from `@beatsheet/motion`, styled your way.

```json
{ "id": "s04", "track": "pic", "fidelity": "rough", "label": "Six printed parts",
  "start": { "kind": "word", "line": "inside", "word": "six" },
  "content": { "kind": "coded", "component": "scenes/Inside.tsx#Inside", "props": { "at": "six" } },
  "captions": false }
```

## Blender show kits

- For a recurring sequence, call `list_show_kits` with the project. Match the kit direction and scene role to the brief. Use `insert_show_scene` with the reviewed `kit`, `version`, `scene`, a `start` anchor and a project `screen` asset for a display. Set `from` in seconds for a recording. Set `alignEvent` to place a named event on the anchor, such as Side A’s `cover` over a cut. For several placements in one edit, use `apply_show_kit` with `placements`. Leave room on both sides of each anchor in every format. After insertion, `scene-event` anchors can cue other shots and sounds. Use `swap_blender_screen` to change one placement.
- For a new 3D scene, check `render_blender` with `status: true`. Work from original designs or source files the creator can share. Use a reference to describe motion, framing and pacing. Leave episode graphics out of the render and any packed source. Begin with a proof. Select an existing `camera`, adjust `materials` by name with #RRGGBB values on unlinked Principled base colors and set `transparent: true` for an overlay. Use `pack: true` on the final to keep an editable .blend with the shot.
- To replace one flat display, point `screen` in **render_blender** at its Blender object. For Side A’s phone use `{"object":"Glass","width":2.6,"height":5.48888,"z":0.056}` with camera `Landscape` or `Portrait`, frames 1–60 at 30 fps (Side A v2). The dimensions are in local XY, centered on (0, 0, z), facing +Z. Keep the surface facing the camera and visible. Use a separate foreground layer for anything passing in front of it. Use timeline markers or explicit `events` with names and absolute Blender frame numbers. Check the opening, the fastest movement, the landing and the last frame in every format.
- Pass the final render ids as `assets` to **insert_show_scene**. Group matching camera angles with the same event times and supply an image or recording id as `screen`. A project keeps its own files. Only if asked to publish, use `save_show_scene` with the shot, scene name, role and a new kit name or a reviewed personal kit id and version. The library omits the replacement. Check anything baked into the files before sharing.

## The scene API

```tsx
import { AbsoluteFill } from "remotion";
import { useScene, useLook, prog, springAt, shakeAt, ease, rand, /* pieces: */ Paper, Ink, Blueprint, Kicker, Slam, Title, Rise, Pop, Chip, Stamp, Counter, Typewriter, Flash, Shake, Viewfinder, ScanLine, Glitch, Media, Split, Grid, Polaroids, Phone, Callouts, Cards, Quote, Code, ThreeCanvas } from "@beatsheet/motion";
```

- `useScene()`:
  - `t`: seconds into the shot; `frame`, `fps` and `duration` too.
  - `width`, `height`, and `u`: one unit at 1080 px on the frame's short side. **Size everything in `u`** and it holds up in every format.
  - `vertical`, and `look` (the project's).
  - `words`: the narration, timed from the shot's start. `word("chunky")` is when a word is spoken; `word("styles", 1)` is its second time.
  - `beats`, and `beat(n, "bar")`.
  - `asset(id)`: a URL for a photo or clip. `file("scenes/files/x.stl")`: a URL for a file you imported.
  - `props`.
- `useLook()`: `paper`, `ink`, `accent`, `accent2`, `accent3`, `color(name, fallback)`, the `display`, `body` and `mono` fonts, `displayWeight`, and `caps` (whether big type goes in capitals). Without a `/look` these are plain neutrals, so set the project's first.
- `Media` shows a photo or clip in the look's grade, like the footage around it. For footage you draw yourself, `gradeFilter(look.grade)` is the CSS `filter`, with `<GradeDefs grade={look.grade} />` beside it.
- Timing:
  - `prog(t, at, dur, ease.out)`: eased 0 → 1.
  - `springAt(t, at)`: lively 0 → 1 that overshoots.
  - `shakeAt(t, at, amount)`: a shake offset in pixels.
  - `ease.{out, in, inOut, back, expo}`, and `rand(seed)` for scatter that stays put.
- Every kit piece takes `at`: seconds into the shot, or a spoken word (`at="chunky"`).

**Rules.** A scene must draw the same picture for the same frame, every time:
- Compute everything from `t` and `frame`. No timers, no `useState` animation, no CSS transitions or animations, no unseeded `Math.random()`.
- Don't fetch from the web: use `asset()` and `file()`.
- Imports: `react`, `remotion`, `three` (and its `three/examples/jsm/...` loaders), `@beatsheet/motion`, and your own files beside the scene.
- Keep type off the edges (about 80u), and keep the bottom fifth of a vertical frame clear for captions and the app's buttons.

## Making things move well

- **Land on words.** A label appears as its part is named, the stat counts as the number is said, the before/after wipes on "transforms". Time with `at: "<word>"`, and start the shot on a word anchor.
- **Keep it alive.** Something should change every second or so: a piece arriving, the camera drifting, a number climbing. A still frame for 2 s reads as dead. `Media` takes `push`; footage shots take `content.motion`.
- **One idea per scene,** with a few words of type, big. The narration says the rest.
- **Layer it:** a background, then the picture, then type, then labels and details, each in the design system. Overlays on a track above footage (the motif, a frame, a label) tie footage and scenes together.
- **Mark chapters** with a change the design system defines (the background shifts, the highlight changes), the same way every time.
- **When a moment earns a hit,** give it weight once: the movement, an envelope-aligned sound cue (call `search_sfx`, and prefer a recording from the footage or a local SFX folder: of the built-in one-shots, only the whooshes, swipes, keyboard and mouse sounds are recorded. The rest are synthesised, which suits tones and risers better than real objects; use `align: "sync"` for curated built-in sync points, `"peak"` on whooshes, `"end"` on risers/reverse-whooshes, `pitch` variation across staggered clicks or tuned `tone-step-1..5`, bound to `scene-event` anchors exported from `events()`), and maybe a flash. Then let the next shots breathe.
- **Shape-morph transitions & monotonic motion:** prefer carrying a hero shape across a cut (8% anticipation squash → expand into incoming background → 93%→100% settle) over generic cross-dissolves; keep camera curves monotonic (no unintended overshoot/reversals) and cover ~80% of hero travel fast, then drift slowly for the rest of the beat. See [pitfalls.md](pitfalls.md) for canvas shadow scaling, ≥2.5u grid lines, 24fps posterisation, and vector-overlay cursors.
- **Use what's real.**
  - `import_file` the product's CAD (STL, GLB) for an exploded view;
  - `capture_page` the site for a phone, scrolling with `fullPage`;
  - the actual launch post goes in a quote, the actual numbers in a stat;
  - real photos and their restyles go in a before/after or a wall.

## Worked examples

`examples/` beside this file. They show technique; restyle them in the project's own design system rather than copying their look.

- **`Hook.tsx`:** the hero photo in a camera viewfinder. The focus box locks on a word, a flash and shake hit on the shutter, and the line slams in as it's spoken. (A camera's motif for a camera: find the equivalent for your project.)
- **`Exploded.tsx`:** the product's own STL parts, assembled, then pulled apart. Each part goes straight out from the middle, a label pins to each as it separates, and the camera is framed with `fit()`.

  To use it:
  1. `import_file` each STL (from the repo's `hardware/stl/`, say).
  2. Copy `Exploded.tsx` with `write_scene`, and restyle it.
  3. Use it as `scenes/Exploded.tsx#Exploded` with `props.parts`: `[{ file, label, sub?, color? }]`.

### 3D in short

`ThreeCanvas` does the WebGL plumbing:
- `setup` builds the scene once, and may be async (load models there).
- `draw(state, t, ctx)` poses the scene for time `t` and can return labels (`ctx.toScreen(mesh)` gives a part's point on the frame).
- `ctx.fit(object, { margin })` frames the camera on anything.
- CAD files are Z-up, so turn the group `-Math.PI / 2` on X.
- Light it like a product shot: a key light, a soft fill, a rim to separate it from the background, and a ground shadow. Flat ambient light looks like a preview.
- Drawn once per frame, as `ThreeCanvas` does, 3D comes out equally sharp everywhere, with hard edges and no blur when it moves, and people read that as a web page. A camera has a lens and a shutter. For a shot that carries the film, draw each frame many times and average them in linear light: each time from a slightly different point on the lens, at a slightly different instant, shifted by less than a pixel. On lit objects move the light a little too, which softens the shadows. Then add a little glow and grain. [cases/depth-chart.md](cases/depth-chart.md) used 40 views a frame. Keep anything that has to be read inside the sharp part.
- Blueprint looks: a `Blueprint` background with `new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0xffffff }))` instead of solid meshes.

## Check it

**Movement first, with `motion_strip`:** closely spaced frames of a transition (`into: "<shot>"`) or a shot, with how much changes between them. Stills can't show a jump, a dead stop, or a transition with nothing behind it. Do every transition and every camera move.

`frame` at a few moments of each designed shot: before things land, mid-move and settled. Look for:
- type cut off at the edges;
- labels on top of each other;
- empty space where something didn't load (a scene that fails shows its error in red);
- type that fights the captions (set the shot's `captions: false`).

Then `review_cut`. It opens with a programmatic **PASS / FAIL verification report** across DOM layout geometry (clipped text, safe margins, caption safe-zone clashes, overlapping text, broken media, runtime scene errors), video/motion health (blank frames, static freezes, strobe spikes), audio levels, timing diagnostics, and hybrid continuity (`clip ↔ coded` and `generated ↔ coded` black-floor/tonal jumps) — fix every `FAIL` before handing off. If a 3D or custom coded scene sits next to camera footage and looks milky or color-mismatched (lifted `p05` black floor or cool CG tint), run `match_grade` ($0, instant) with `targetShot` on the coded scene and `referenceShot` on the adjacent clip to write an opt-in per-shot `grade` that blends it seamlessly into the footage. Its design pass also shows every designed shot larger, at three moments, with what the project says about its design, and saves a low-res preview MP4 (with sound) beside it. If your runtime can read video files, watch that preview MP4 to judge real easing, rhythm and animation timing. Critique the designed shots as a design lead would and fix the three weakest things.

## Max Pass (Adversarial Craft Polish)

Before handing off any hero coded/3D scene, run one deliberate **Max Pass** hunting "too clean / template CG" tells:
- **Surfaces & depth:** flat untextured surfaces, missing contact shadows, uniform lighting with no specular/rim separation, or sterile backgrounds with zero subtle atmospheric depth.
- **Secondary motion & settle:** rigid linear motion, everything stopping on the exact same frame, or a held hero moment with zero subtle camera breathing / micro-drift.
- **Hybrid match:** lifted CG black floors (`p05`) or cool digital cast next to real footage — run `match_grade` and check `compare_frames` (`BEFORE | AFTER`, saving snapshots before/after the pass) so every upgrade is visibly verified.

If you can start a subagent, have it look at the designed shots (using `frame`, `compare_frames`, or the saved preview MP4 and design sheet) and the brand's references and name the three weakest things without your reasoning: a fresh eye is harsher.
