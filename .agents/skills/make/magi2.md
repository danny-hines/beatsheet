# Directing MAGI-2 (Sand.ai)

MAGI-2 (Higgsfield: 1080p at 25 fps, 4–30s, flat **8¢/s** including blockouts, up to 10 images + 5 videos + 5 audio clips, native sound + seed) parses prompts **fundamentally differently from Seedance 2.5**. Never copy a Seedance/Scenecraft prompt directly into MAGI-2 without adapting it to these rules.

## Division of Labor: When to Pick MAGI-2 vs. Seedance 2.5

- **Pick MAGI-2 (8¢/s 1080p, up to 30s):** Complex B-roll, packed crowds, weather/environments, multi-shot action/stunts/fights, vehicles, POV shots, strong typography/UI consistency, fast 12–30s multi-shot mini-sequences to mine with `split_at_cuts` + `comp_takes` ($0.96 for 4 perfectly matched 1080p shots!).
- **Pick Seedance 2.5:** Hero close-up dialogue, subtle facial micro-acting, real-person likeness (via Tein), draft-to-final workflow (`fromDraft`), and highest photographic skin/color finish.

## Hard Technical Constraints (Checked by `lintPrompt`)

1. **15,000-character hard cap:** Never exceed 15,000 characters total (including beatsheet's reference manifest). Compress by tightening `ASSETS` to drifting traits only — never cut locks or beats.
2. **Whole seconds ONLY:** Runtime and every shot cut boundary MUST be whole integers (`0–4s`, `4–7s`, `7–11s`). Never write fractional boundaries like `3.5s`.
3. **STRICT BAN on optical flaws (opposite of Seedance/Scenecraft!):** **NEVER** write `film grain`, `halation`, `bloom`, `chromatic aberration`, `lens flare`, `anamorphic flare`, or `vintage lens artifacts` in MAGI-2 prompts. MAGI-2 degrades and over-artifacts on optical-flaw tokens. Keep it crisp large-format spherical.

## The 15-Slot SYNOPSIS-First Spine

Use `rawPrompt: true` on `generate` when writing a full structured MAGI-2 prompt:

1. **`SYNOPSIS` (AT THE VERY TOP — unique to MAGI-2):** 3–5 plain-language sentences pitched like a director to a crew: where/when, who by visual handles, what happens, and the emotional turn. MAGI-2 anchors global narrative coherence to this opening pitch.
2. **`HEADER`:** Whole-second shot ranges summing cleanly (`shot 1 0–4s, shot 2 4–8s, shot 3 8–12s`), hard cuts, real-time default (carve slow-mo per *whole shot*: `Shot 2 is entirely true slow motion, 4x slower than real life`), plus the **Cut Rule verbatim**:
   > `No two consecutive shots share a focal length, camera height, or side of the action.`
3. **`STYLE`:** Compact single paragraph, large-format spherical, `NOT a 3D render, NOT a game engine, NOT a cartoon`, 24fps/180° shutter, pore-level real skin, zero optical flaws. For creatures/masks: `practical prosthetic makeup on a real actor, wet eyes, matte painted skin, never CGI.`
4. **`NO ON-SCREEN TEXT — CRITICAL`:** Compact verbatim overlay ban (no captions, subtitles, watermarks, UI, logos); physical printed labels/signage live inside `ASSETS`.
5. **`CRITICAL BLOCKS` (max 4, tailored to MAGI-2's failure modes):**
   - **`THE REFERENCE SHEETS — CRITICAL`:** Beatsheet automatically adds a whole-person guard whenever headless `outfitSheet` or `faceSheet` images are attached; reinforce if needed (`Only faces and garments carry over — never panel grids, gray backdrops, or headless mannequin necks. Every person is whole with their head inside the scene.`).
   - **`NOBODY MOVES IN SYNC — CRITICAL` (Crowd Desync):** Defeats MAGI-2's synchronized-crowd bug. Ban identical swaying/clapping/bouncing/blinking and list **6–10 distinct concrete activities** different people are doing simultaneously (`one checks a watch, two argue near a pillar, a bartender wipes a glass, someone ties a shoelace... never resetting, never looping`).
   - **`THE [GROUP] — CRITICAL` (Group Exclusion):** State exact member count and explicitly keep extras out (`Nobody else stands between them, inside the huddle, or behind them; others nearby stay a full step away, facing elsewhere, ignoring them`).
   - **`THE [WEATHER]` (Environment as Behaviour):** NEVER write lazy adjectives (`"heavy rain"`, `"windy"`, `"crowded"`). Write observable physical surface reactions (`puddles pocked and boiling with splash crowns; water pouring off awning edges in ragged streams; tires throwing wet spray; fabric darkening and clinging; droplets running off chins and knuckles`).
   - **`THE HANDS AND THE [PROP]`:** Pin `LEFT` / `RIGHT` in ALL-CAPS and name the exact shot where a prop changes hands or state.
6. **`ASSETS`:** Keep compact (save char budget): visual handle + **only identity markers that drift** (bangs, tattoos + which arm, eyewear, plus `"the jacket/shirt stays on in every frame"` so MAGI-2 doesn't drop open layers mid-action) + `100% match to the reference`. For location refs: `Geography and materials only; camera positions are free.`
7. **`GEOMETRY MAP`:** Lateral positions, depth planes, vertical levels, off-frame landmarks, explicit `her own left` vs `screen-left`.
8. **`FIRST FRAME`:** Already in motion on frame 1; `No empty establishing hold.`
9. **`ACTION TIMING` (merges Optics + Camera into each shot line!):**
   - Format: `SHOT N (0–4s, 84° / 24mm, low-angle ground dolly push): one clear physical action.`
   - **STRICT ONE ACTION PER SHOT:** MAGI-2 smears or morphs two bodies acting simultaneously in one shot. Split cause into Shot N and effect into Shot N+1, or hold one body still while the other moves.
   - **THE CUT RULE:** Every cut MUST change **lens + camera height + side/angle together** — moving a step closer on the same lens causes MAGI-2 to merge the two shots.
   - **8-Step Lens Ladder:** `107°/16mm` · `84°/24mm` · `63°/35mm` · `47°/50mm` · `34°/70mm` · `29°/85mm` · `24°/100mm` · `18°/135mm`.
   - **Physical action prose over jargon:** Describe body/object mechanics (`the rear wheel lifts high as his torso pitches forward over the bars`), not just jargon (`he does a stoppie`).
   - Close with: `No stabilized gimbal glide, no floaty drone; every camera move physical and continuous within its shot.`
10. **`LIGHT & COLOUR`:** 70/20/10 sourced color bands, no fixture names, **positive light descriptions only** (describe light that *is* in frame), `no crushed black silhouettes`, and on club/concert lighting: **`No beam ever rests on anyone; moving light only slices across faces and passes.`**
11. **`ATMOSPHERE`:** Continuous full-frame density gradient (for clubs: `thick settled uniform haze, never wispy`); `Nobody exhales visible breath unless asked.`
12. **`PHYSICS` + Solid-Collision Anti-Phasing:** Mass/weight chain + verbatim anti-phasing rule:
    > `Nothing passes through anything — furniture, bars, rails, doors, and vehicles are solid; people route around them with visible clearance. Nothing floats, nothing slides without traction.`
13. **`ACTING` (Anti-Overacting + ALL-CAPS Signature Behaviours):**
    - MAGI-2 overacts melodramatically unless restrained: `Small and real. Emotion lives in the eyes and corners of the mouth. Never overplayed — no filler nodding, no theatrical gasps, no fist pumps unless asked. Nobody looks into the lens.`
    - Define repeatable physical motifs in **ALL-CAPS** once (`THE CORNER SCAN`, `THE EASY LEAN`, `THE HELD BEAT BEFORE SMILING`) — MAGI-2 tracks capitalized motifs cleanly across cuts.
14. **`AUDIO`:** Material-specific diegetic sound + explicit suppression tail (`No music, no score, no words, no humming, no ambient pad, no drone, no swell`). Note: timeline-synced `audioRefs: ["music"]` or `["speech"]` automatically mute MAGI-2's native audio (`generate_audio: false`) so it never echoes over the cut's mix.
15. **`LOCKS` — Numerical Count Locks Beat Negative Lists:**
    - End with ordered beat chain + prop/hand state + **explicit numerical COUNT LOCKS**:
      > `Counts: kicks: three. Falls: zero. Spoken lines: zero. Helmets on him: zero. Cuts: three.`
    - Plus matte skin + anti-CGI closing line (no grain/halation!).
