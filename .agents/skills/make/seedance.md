# Directing Seedance 2.5

Seedance 2.5 (4–15s on most routes; up to 30s where supported; 30 image refs + up to 3 reference videos + reference audio) behaves like a **physics engine, not a mood board**. Every word should produce a visible pixel or an audible sound; cut abstract mood adjectives.

Use `rawPrompt: true` on `generate` whenever you write a full structured spine below so beatsheet preserves your slot order and `@cast` / visual handles without duplicating inline prose.

## 1. The 16-Slot Physics-First Spine (scale down cleanly for 5s single shots)

Keep facts in **one slot only** (target 600–1,200 words for multi-shot chunks; hard ceiling ~1,200 words on dialogue prompts so the script doesn't drown; up to 10,000 chars for complex non-dialogue action sequences):

1. **HEADER:** Exact shot count, total runtime, exact summing timecodes (`0.0–3.5s`, `3.5–7.0s`, `7.0–10.0s`), cut policy (`Hard cuts between them, no transitions, no dissolves`), speed policy (`All shots real-time, no slow motion, no speed ramping anywhere` — carve slow-mo by exact timecode if wanted), and for dialogue: `cuts fall between lines and never inside a word`. For single shots: `One continuous shot, no cuts.`
2. **STYLE / GLOBAL LOOK:** `look.cinematography` prefixes automatically (or state camera format, 4-part anti-render quad: `NOT a 3D render, NOT a game engine, NOT a game-cutscene aesthetic, NOT a cartoon`, operating style, skin texture, and cadence: `real-time 24fps, true 180-degree shutter with natural motion blur, no frame interpolation, no ghosting, no high-shutter video crispness`).
3. **NO ON-SCREEN TEXT — CRITICAL:** Put high up, verbatim, zero carve-outs — especially mandatory on dialogue clips where speech triggers social-media auto-captions:
   > `NO ON-SCREEN TEXT: no captions, no subtitles, no titles, no lower thirds, no watermarks, no logos overlaid on the image, no timecode, no UI or social-media overlays anywhere in the frame.` (Add `no Chinese characters, no Korean characters` when non-English speech appears.)
4. **CRITICAL BLOCKS (max 4, ALL-CAPS headers):** Only for failure-prone invariants: `THE SCRIPT`, `THE REFERENCE LOCKS LOOK, VOICE AND PERFORMANCE` (for `cast.voiceSheet` video refs), `ONE MOUTH SPEAKS AT A TIME`, `THE SINGING` + `THE MOUTH IS ALWAYS VISIBLE`, `THE STROBE`, `NOBODY ELSE IS IN THE FRAME`, `THE LANGUAGE`.
5. **ASSETS:** Per character (60–110 words): height (cm) · build & skin · permanent markers (`blunt bangs present in every frame`, known-drift guards like `BROWN eyes, never blue`) · wardrobe (1 clause/garment) · `VOICE` (for a `cast.voiceSheet` video ref: `Voice: exactly the voice heard in the attached speaking reference`) · `THIS SCENE`. Props state real-world scale in cm **and** against a body part (`20cm knife, shorter than the forearm`).
6. **GEOMETRY MAP:** Absolute lateral placement (`screen-left` vs `her own left` — never conflate!), depth planes (sharp vs soft), vertical alignment, seating/facing locks (stops seat-swapping across cuts), and speaker face orientation so mouths stay readable.
7. **FIRST FRAME:** Kills dead 0.5–1s holds in References mode: `"Already mid-conversation / mid-stride on frame 1 — no empty establishing hold, no static pause before the action starts."`
8. **OPTICS — Degrees First, mm in Brackets (Seedance snaps to degrees):**
   - `107° (14–16mm)` · `84° (20–24mm)` · `63° (28–35mm)` · `47° (40–50mm)` · `34° (60–70mm)` · `29° (75–85mm)` · `18° (100–135mm)` · `12° (180–200mm)` · `8° (300–400mm)`.
   - **Lens Defense Battery** (stops Seedance defaulting back to 50mm on wide or long lenses):
     - Long (`≤29°`): `This is a LONG lens — strong telephoto compression, background pulled close and thrown soft, one face sharp at a time. NOT wide-angle, no deep focus.`
     - Wide (`≥84°`): `This is a WIDE lens — deep spatial exaggeration, strong foreground-to-background parallax, crisp environmental perspective. NOT telephoto.`
   - Lock per shot: `LENS LOCK SHOT 1 = 84° (24mm). No focal drift mid-shot.`
9. **CAMERA — 4 Physical Registers:**
   - `Locked-off (0°)` · `Gentle handheld (3–10°)` · `Heavy handheld (12–25°)` · `Violent handheld (25–45°)`. Dialogue defaults to locked-off or gentle.
   - Always close handheld descriptions with: `never locked, never stabilized, never gimbal-glide, never floaty drone — real shoulder-mounted mass, breath, human over-correction, every frame continuous in its own travel.`
10. **LIGHT & COLOUR:** Physical direction, quality, and color temperature (never fixture names like "softbox" or "Arri") + **70/20/10 three sourced color bands** (`~70% ...; ~20% ...; ~10% ...`, every band tied to a physical surface or light source in frame).
11. **ATMOSPHERE:** Continuous full-frame scattering gradient naming foreground → midground → background planes; **never** generic fog/mist/god-rays unless physically justified. Low macro contrast, high micro texture.
12. **ACTION TIMING:** Timecoded beats with explicit `3.5s HARD CUT` markers (for `multiShot: true`), **every visible body given a concrete action in every beat**, every silent listener explicitly given `says nothing in this beat: [observable physical reaction]`, plus **immediate-reaction cues** so characters react on the exact beat instead of freezing.
13. **PHYSICS (6-link chain):** `mass → contact → deformation → rebound → secondary lag → contact shadow → nothing floats, nothing slides without traction.` Use concrete units (`cm`, `kg`, `km/h`).
14. **ACTING:** Brow movement matched to each beat (highest-yield cue), natural blinking, explicit eyeline targets, emotional slides rather than static states. With a `voiceSheet` video ref, direct *which* emotion and defer *how* to the reference.
15. **AUDIO & MUSIC SUPPRESSION TAIL:** Material-specific foley (`heavy sole thud on damp grass`, not `footsteps`) + named room acoustics + timed silences + verbatim **Music Suppression Tail** (plain `"no music"` lets ambient drones/pads leak in):
    > `No music, no score, no singing, no humming, no laugh track, no ambient pad, no swell, no drone, no rising tone, no added foley beyond what is physically in frame, no voices off-frame beyond the scripted lines.`
16. **LOCKS:** Positive ordered action chain + continuity pointers + matte skin & anti-CGI tail.

## 2. The 3-Pass Dialogue System & Mouth Mechanics Polarity Rule

- **Word Budget:** Max **2.5–3.0 spoken words per second** (`lintPrompt` flags excess). Over-budget dialogue accelerates unnaturally or drops syllables.
- **3 Verbatim Passes (only sanctioned repetition):**
  1. **`THE SCRIPT — CRITICAL` (Slot 4):** Numbered verbatim lines ONLY — **zero delivery notes** (delivery directions here leak into spoken words!), never ALL-CAPS for shouting, explicit timed pauses `(two seconds of silence — nobody speaks)`.
  2. **`ACTION TIMING` (Slot 12):** Verbatim lines again bound to physical gestures + explicit `says nothing in this beat:` on every listener + `ONE MOUTH SPEAKS AT A TIME — CRITICAL` (unless naming an exact cut-in overlap word).
  3. **`AUDIO` (Slot 15):** Verbatim lines a 3rd time with delivery cues: **volume, pace, pitch, stressed word in quotes, audible emotion, breath, room acoustics, regional accent** (with a `voiceSheet`, open with `in her reference voice,`).
- **Mouth Mechanics Polarity Rule (CRITICAL):**
  - **Generated speech (no attached vocal track):** **NEVER** describe tongue, jaw drop, lip rounding, or closure counts — it makes Seedance chew words robotically.
  - **Attached-track singing / lipsync (`videoRefs` or `audioRefs` carrying the voice):** **ALWAYS** include exact verbatim section lyrics/text + phoneme visemes (`P/B/M` full lip seal, `F/V` upper teeth on lower lip, `O/W` rounded lips, `AH` open jaw) + **counted bilabial closures on named words** (`"five crisp lip seals on 'please', 'bring', 'spoons', 'peas', and 'Bob'"`), plus `THE MOUTH IS ALWAYS VISIBLE AND ALWAYS READABLE`.

## 3. Speaking Video Character References (`cast.voiceSheet`) & Tein Real People

- Prefer `make_voicesheet` in Turn 3 for any character who speaks on screen: it pairs their face sheet/portrait with a 5–15s whole-second black-screen MP4 voice track (real 8s phonetic pangram recording OR ElevenLabs `design_voice` + `eleven_v4`) to create a reusable two-panel speaking video reference (`cast.voiceSheet`).
- Attach it in `generate` via `videoRefs: [{ kind: "cast-video", cast: "<id>" }]`. This locks **face-in-motion + voice timbre + acting cadence** in one slot — AND works on **Tein** (where real people are permitted, via black-screen MP4 fallback even without a dedicated audio field).
- For recurring hero props whose size matters in hands, generate a silent `scaleVideo` with `make_prop_scale` and pass `videoRefs: [{ kind: "prop-scale", cast: "<propId>" }]`.

## 4. Video Extension (`extend`), Infinite Camera Angles (`reangle_clip`), & Multi-Shot Mining

- **Seamless Extension (`generate` with `extend: { asset, mode }`):** Instead of `still_from_clip` → `start` (which loses camera inertia, lighting momentum, and velocity), pass `extend: { asset: "take", mode }` with one of the 6 archetypes: `carry-on`, `break-hold` (breaks a held pose within the first 0.25s), `new-beat`, `camera-move`, `dialogue-carry`, or `ending`. beatsheet feeds the trailing 2–3s with audio intact and injects the continuity lock automatically.
- **Infinite Camera Angles (`reangle_clip`):** Turn one live-action or generated take into multi-camera coverage (low 24mm, 85mm over-shoulder reverse, wide tracking, etc.) while locking performance and audio. Defaults to **+1s tail padding** (prevents Seedance truncating the final beat) and auto-registers into a shared `asset.angle` multicam group! For Pass-2 **Evolution** (upgrade wardrobe, lighting, or location on top of an edited multi-angle sequence), pass `fromCut: { from, to }`.
- **Multi-Shot Dialogue & Action Chunks (`multiShot: true` + `split_at_cuts` + `comp_takes`):** For 2-person dialogue exchanges or tightly choreographed 12–15s beats, generating one multi-shot sequence preserves seating, eyelines, and lighting better than isolated 3s clips. Run `split_at_cuts` on the finished takes, then use `comp_takes` to mine the best sub-ranges across takes onto the timeline like a DAW.
- **Strobe Quarantine:** On club/concert/lightning shots, explicitly write: `The stepped quality of this sequence comes entirely from the strobe lighting, never from broken footage. Camera motion between flashes stays continuous and smooth; dim secondary ambient glow keeps silhouettes readable in dark frames.`
- **Draft-to-Final (`fromDraft: "take"`):** Always iterate on 480p roughs (`draft: true` on fal, Tein, Runway, Higgsfield), then finalize the winning take at 1080p via `fromDraft: "take"` without re-rolling.
