# Vibe: polished product demo

Somebody who'd never heard of it understands what it does, and it felt good to watch. For software launches, app demos, feature announcements and website hero videos. This file has the little that seems to hold for all of them, the choices to make, how to handle beatsheet's pieces, and [cases](../cases/README.md): films that worked, and what they went through on the way.

**How much to trust it:** one software demo and one film about a physical object have been judged so far. Leave any of this when the product gives you a reason.

## What any product demo has to do

- **Show the real thing.** A recording of what the product does, or at least sharp screenshots. Ask with `hand_off` (`provide`) when there's none; `capture_page` takes 2x stills of anything public. Never draw a fake interface.
- **Make one thing clear:** what you do, and what you get for it, seen and not only claimed.
- **Be readable where it's watched.** On a phone, a whole desktop window isn't. Check the smallest thing that has to be read at that size.
- **Have a reason for its order.** If two shots could swap places without anyone noticing, ask what connects them.
- **Leave the name up long enough to read,** and still.

## The choices

Think of three films that differ in the first row before settling on one, and show them with `hand_off` when the person hasn't said what they want.

| Choice | Some ways | What might decide it |
|---|---|---|
| **What holds it together** | Something on the product's own screen that changes as it goes. One task followed from start to finish. One person using it. A before and an after. A question and its answer. The same screen, getting fuller | What this product has that others don't, and whether its value is in a moment, a result or a change |
| **Where it opens** | The result. The problem. A detail from very close. A line of type. The action already happening | The strongest thing you have. Type alone when the line is stronger than any picture |
| **How the product appears** | Recording full frame. A device in 3D. The interface floating on its own. A hand holding it | Whether scale and place matter, or only what's on the screen |
| **The room** | Dark, light, the brand's colour, a real desk | The interface: a light one glares in a dark room, and a dark one in a dark room can leave the frame nearly black |
| **Words** | None, a few per shot, a narrator | How much the picture says by itself, and whether it's watched with sound |
| **Pace** | One long move. A few held shots. Quick cuts to a beat | How much there is to read, and who's watching |
| **Sound** | Percussion, a synth with character, something warmer, or only the product's own sounds | The product and its audience. Try more than one and let the person hear them |

Write what you chose and why in `DESIGN.md`, and the shots in `BEATS.md`. `search_ingredients` with `vibe: "product-demo"` lists pieces that suit a calm, polished film. None is required, and shots written for this product with `write_scene` often carry the ones that matter.

## Cases

- [beatsheet's own demo](../cases/beatsheet-demo.md): twenty seconds, no narration. A film put together from ready-made pieces lost to one that was a single camera move along the product's timeline, and it took four soundtracks to find the right one. Read it for finding what connects the shots, and for choosing music.
- [Continue?](../cases/continue.md): 44 seconds about an arcade cabinet built round a discontinued smart display, rendered in Blender. A countdown runs through it, and one part goes on at a time. Read it for a subject most viewers won't recognise, for an assembly people can believe, for text on a screen shot close up, and for making a song with no build have one.

## Handling the pieces

Not taste, only what makes them work:

- **Boxes.** Take a `frame` of the recording for each control that matters and write down its place on the display, 0..1: `{ x, y, w, h }`, with a little of what's around it. Device moves and the pointer use these.
- **`expand`** goes from what's on a display to the whole of it full frame. From a known box, give `from: { x, y, w, h }`. To reach a *part* of the display, let the device's camera travel (`moves: [{ at: 1.6, to: "front" }, { at: 3, to: <box> }]`); expanding into a shot that opens on a part makes the interface jump. The display has to be upright and unobstructed when it starts.
- **`push`** puts two shots side by side, and **`through`** goes into one and out in another.
- **A recording across two shots:** `from` of the second is `from` of the first plus its length, so it never jumps.
- **Something to read and a moving camera** compete. Finish the move, then let the click, the typing or the result happen, and set `from` on the recording to match.
- **A line beside a device:** `side: "left"` and the device in `hero-right`, on a track above.
- **Joins inside one scene.** One file can hold both sides: draw the product as one world with a camera over it, and start each shot from the pose the last ended on. `useScene().start` is the shot's place in the cut.

**Sound:** work out the tempo that puts the main moves on beats before asking for music, and expect to cut what comes back. `sync` can put one note of it on one moment. Ask before generating. The built-in whooshes, swipes, keyboard and mouse sounds are real recordings; other built-in objects (pens, paper, locks) are made by code and can sound it. Aim for a mix near -16 LUFS before export (`review_cut` reports it), because export brings everything to -14 and lifts a quiet mix's flaws with it.

## Check it

1. **Show the frames to somebody who doesn't know the product** (or a fresh agent) and ask what it does.
2. `motion_strip` on every transition (`into: "<shot>"`) and device move (`shot: "<shot>"`). Two humps in the change bars mean two moves fighting; a tall bar beside nothing means a jump; look for empty or black frames.
3. `frame` at the end of each hold: readable at phone size, with one place to look?
4. **The contact sheet from across the room.** If most of it is empty, the pictures may be too small.
5. **Compare it with the case you read.** Is it alike because the problem is alike, or because it was there to copy?
