# Motion Design Craft & Pitfalls

Distilled craft rules for crisp, agency-grade SaaS, product, and brand motion design in beatsheet (`write_scene` + `SfxCue` + `review_cut`).

## 1. Transitions & Motion Mechanics

- **Shape-Morph Transitions Beat Cross-Dissolves:** Cross-fading two unrelated scenes reads like a slide deck. Instead, carry one hero shape across the cut:
  1. **8% anticipation squash** on the outgoing hero shape;
  2. **Rapid expansion** filling the viewport while shifting to the incoming background color;
  3. **93% → 100% gentle ease-in** settling the incoming composition inside the expanded canvas.
- **Monotonic Non-Reversing Camera Curves:** Never let a camera keyframe spline overshoot or rock backwards between stops. Keep camera drift, pan, zoom, and rotation **monotonic** between beats — if a camera eases in, let it glide continuously rather than stopping dead or bouncing back.
- **Cut to a Clearly Different Angle, or Don't Cut:** Two nearly equal views of the same thing side by side read as a glitch. Put the last frame of each shot beside the first of the next. If they're close, make it one move, or change the angle and the size.
- **No People Built from Primitives:** Capsule limbs and a ball for a head look goofy beside a well-made object. Show the object without anyone, or use real footage, a generated clip or a properly modelled figure. A primitive figure is fine as a grey blockout that nobody sees in the finished film.
- **Model What Everyone Watches:** The same goes for the one object the eye follows. A train of rounded boxes got through our own checks and looked like "basic shapes" to the first person who watched it at full screen. Work from photographs of the real thing, and look at it that big before showing the film.
- **"Fast, Then Slow for Longer":** Hero arrivals should cover ~80% of their distance in the first ~25–35% of the move (`ease.expo` / `ease.out`), then **drift softly for the remaining 65–75%** so the eye can read the frame without feeling frozen.
- **Zero End-Card Drift & True Visible-Bbox Centering:**
  - The final brand lockup / CTA card must **stop completely still** for the last 1.0–1.5 seconds (zero micro-creep, zero floating wobble).
  - Center logos and lockups by their **visible ink bounding box**, not raw SVG viewBox padding (an off-center SVG canvas makes the end card look slightly crooked even at `left: 50%`).

## 2. Typography & Visual Restraint (Sleek / SaaS / Editorial)

- **Sentence case** beats ALL-CAPS for modern SaaS and product UI copy (`caps: false` in `/look/fonts`).
- **Tight display tracking:** `-0.02em` to `-0.04em` on large headings; generous line height (`1.05–1.15` display, `1.4` body).
- **Blur-to-sharp word stagger** (subtle `8px → 0px` blur + `12u → 0` rise + opacity over `0.35s`) or clean baseline clip-mask rise looks dramatically more refined than `Slam` / spring bounce on sleek brands. Reserve hard slams, shakes, and bounces for loud, playful, or comedic briefs only.
- **Gradient text on dark backgrounds only:** Subtle light-to-tinted gradients read crisply on dark `#0b0d12` stages; on light paper backgrounds, stick to crisp solid ink.
- **Max ~6 words per screen** (captions aside). Let narration carry the explanation; visuals carry the headline, diagram, or product state.

## 3. Envelope-Aligned Audio & Scene-Emitted Events

- **Export pure `events(props, duration, ctx)` from coded scenes:** Derive every animation hit time (`card-enter`, `badge-lock`, `chart-peak`, `morph-fill`) from the exact same constants your React component renders with, and export them:
  ```tsx
  export function events(props: Props, duration: number, ctx: SceneEventContext) {
    return [
      { name: "card-enter", t: 0.35 },
      { name: "total", t: ctx.word("total") ?? 1.2 }, // spoken words and beats, as useScene() gives them
      { name: "badge-lock", t: 1.6 },
    ];
  }
  ```
  Then bind `/sfx` cues directly via `{ "kind": "scene-event", "shot": "s04", "event": "badge-lock" }` (with optional `quant: 12` for posterised animation). Re-timing a scene automatically keeps every sound frame-locked!
- **Align SFX by envelope marker, never raw start:**
  - **Risers & swells (`riser`, `suction`):** set `align: "end"` (or `align: "peak"`) on the reveal anchor so the swell builds *into* the hit and cuts cleanly on the exact frame!
  - **Whooshes (`whoosh`, `whoosh-soft`):** set `align: "peak"` on the transition midpoint so the swoosh peaks right across the cut/morph.
  - **Impacts & UI clicks (`sub-hit`, `impact`, `ui-pop-soft`, `marimba-click`, `pop`, `tick`):** set `align: "start"` (or `"peak"`) right on the visual landing frame.
- **Modern SFX Taste Rules:**
  - Use **whooshes ONLY for real physical travel** (pan, swipe, object flying across frame) — never slap a loud whoosh onto a static hard cut.
  - Cuts, shape morphs, and UI locks want subtle **`ui-pop-soft`**, **`marimba-click`**, **`tick`**, **`suction`**, or **`sub-hit`** (gain `0.25–0.5`).
  - Avoid cliché cash-register dings or long mechanical typing loops on sleek SaaS videos.
  - **Vary `pitch` (`0.94–1.18`) and `gain`** across repeated UI clicks/staggered cards (e.g. subtle ascending `0.95 → 1.02 → 1.10` ratchet) so lists feel musical instead of robotic.
  - Layer a quiet looping ambient bed (`type: "bed"`, `sound: "bed-room-tone"` or `"bed-pad-warm"` — legacy aliases `"air-bed"`/`"pad-warm"` also work — `gain: 0.12–0.25`, with `fadeIn`/`fadeOut` and anchor-bound `env` dips) underneath sparse motion sections so silence never feels like an audio drop. Call `search_sfx` to find the exact CC0 studio sound or local library match before calling `generate_sfx`.
  - Sit music **8–10 dB below** narration/SFX; pass `fromCut: true` to `generate_music` so beat/section turns match your cut's actual shot cadence. If the picture is already timed to a beat, ask for that tempo: a song at another one has to be rebuilt or made again.

## 4. Technical Rendering Pitfalls Checklist

| Pitfall | Fix |
|---|---|
| **Canvas shadows shrinking or blowing out at different resolutions** | Scale `shadowBlur`, `shadowOffsetY`, and stroke widths strictly by `u` (`width/height` short-side unit), never raw pixels. |
| **Thin 1–2px grid/hairline shimmer under H.264 compression** | Keep animated background grid lines and thin vector rules `≥ 2.5–3.5u` with lower opacity (`0.08–0.16`) rather than 1px full-opacity lines. |
| **Posterised stop-motion / 8-fps or 12-fps look jittering at 30fps** | Use a **24 fps** format (divides evenly by 12, 8, and 6) whenever doing posterised boil/illustration motion, and pass `quant` on `scene-event` anchors to snap SFX onto the exact quantized frame. |
| **A long Blender render going wrong partway** (a colour turned black for the last 15 frames of one film, and one window lost its picture in a test of another) | Keep the approved rough's frames and compare every final frame with them at a small size. Picking out a few to look at misses it. Render bad frames again in a fresh process. |
| **Something on a path flips round in one frame,** where a real road, river or track turns tighter than it can | Give it a path of its own with the tight bends opened out, spaced by distance along that path, and leave the drawn line as it was. Then print its heading for every frame and look at the biggest change: `review_cut` doesn't catch this. |
| **Abrupt linear opacity cuts on glows or beds** | Use smoothstep or half-sine fades (`0.5 - 0.5 * Math.cos(Math.PI * k)`) instead of linear `0 → 1` ramps. |
| **Blurry zoomed-in UI icons / cursors** | Render zoomed UI callouts, cursors, and badges as crisp inline SVG vectors over the screenshot rather than scaling a raster crop past 1.5×. |
| **Text fighting captions** | Set `captions: false` on any scene whose on-screen kinetic type already speaks the line, and keep vertical frames' bottom 20% clear. |

## 5. Design Backwards + Storyboard Gate + Above-Board Check

1. **Design Backwards from the Ending:** Lock the final payoff / end card first (logo, tagline, URL, visual world), then design the hook and middle beats so everything builds inevitably toward that final frame.
2. **Numbered Storyboard Gate (in `BEATS.md`):** Before coding complex scenes, write a compact numbered table: `# | Time / Anchor | VO / Text | Visual & Motion | → Transition into Next`. Review pacing and transitions before writing TSX.
3. **Above-Board QA Check before handing off:**
   - Every statistic, quote, and claim matches real source material (never invented placeholder numbers).
   - Captured UI screenshots are scrubbed of private emails, API keys, tokens, or personal data.
   - Fonts, music, and any imported media/models respect the brief's commercial license requirements.
