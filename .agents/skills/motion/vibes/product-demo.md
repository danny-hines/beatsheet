# Vibe: polished product demo

Calm confidence: one product in one well-lit room, a camera that knows where it's going, and time to read. For software launches, app demos, feature announcements and website hero videos. `search_ingredients` with `vibe: "product-demo"` lists every piece with its JSON; this file says how to put them together.

## Before the first shot

1. **Get the real product.** Everything here depends on it: a recording of the one thing the product does, or at least sharp screenshots. Ask for a recording with `hand_off` (`provide`) when there's none; `capture_page` takes 2x stills of anything public. Never draw a fake interface.
2. **Choose the room.** Dark interface: `stage-dark`. Light interface: `stage-light`. Use it on every shot, so each transition stays in one place. `stage-accent` is for one moment at most.
3. **Choose the face.** The brand's own font if it has one. Otherwise pick one of the vibe's typefaces by who the product is for, `add_font` it in 400 and 600, set `fonts.caps: false`, and use it for everything.
4. **Find the boxes.** Take a `frame` of the recording for each control that matters and write down its box on the display, 0..1: `{ x, y, w, h }`. Include a little of what's around it. Moves and the pointer use these numbers.
5. **Find the thread.** One thing from the product that can travel through the whole film and change as it goes: in a delivery app the line of the route, in a budgeting app the total on a receipt, in a design tool one colour. Look for it in what this product alone has on its screen. Say in one sentence what it is in each shot. This is what makes a film out of a row of nice shots, and it comes before choosing any piece.
6. **Write the lines,** in `BEATS.md`: what the viewer can do, in two to five words each. Then the shot that proves each one.

## The shape of 20 seconds

What each part has to do. How is yours to design, and it should come from this product:

| Part | Its job | Often |
|---|---|---|
| Open, 2–2.5s | The most striking picture there is, moving from the first frame, with a line of up to five words | Something the product made, or one detail of it from very close. Type alone only when there's no picture worth opening on |
| The product, 3s | The whole thing, once, and how it belongs to what we just saw | `kit:Device` laptop or phone, `hero` settling to `front` |
| What you do, 3–5s | One action, large and readable, start to finish | The same device shot carrying on into the control with `moves`, or the recording full frame |
| What happens, 3–5s | The result of that action, seen and not only claimed | The part of the interface that changes, on its own and larger than life |
| What you get, 2.5s | The finished thing, big | Full frame, or on the device people will see it on |
| End card, 2.5s+ | The name and one line, still for the last 1.5s | The thread comes to rest as part of the name |

## Getting from shot to shot

**The best transition is the thread changing into its next form:** in a parcel app, the bars of the barcode spread out into the stops of the route, and the last stop drops as the pin on the door. Write those in the scenes themselves. One file can hold both sides: draw the product as one world with a camera over it, and have each scene start from the pose the last one ended on (`useScene().start` is the shot's place in the cut, for anything that has to keep running across the join). Such joins are plain cuts nobody sees. Aim for at least two in the film.

The stock ones are for the joins the thread can't make:

- `expand` when the next shot is what's on the display and fills the frame with the whole of it. From a box you know, give `from: { x, y, w, h }`. To go into a *part* of the display, don't cut at all: let the device's camera travel there (`moves: [{ at: 1.6, to: "front" }, { at: 3, to: <box> }]`). Expanding into a shot that opens on a part makes the interface jump.
- `through` once, into the result.
- `push` where two shots sit side by side in meaning: this, then this. Twice at most. If a push could go between any two shots in the film, look for the reason these two are neighbours.

## What makes it look expensive

- **Show the interface large.** On a phone, a whole desktop window is unreadable. After the one wide shot, every shot of the interface is of a part of it, 30 to 45% of the display's width. In a vertical cut go tighter.
- **Camera, then action.** Finish a move, wait 0.2s, then let the thing happen: the click, the typing, the result. Set `from` on the recording so the action falls there.
- **Let the recording run.** One continuous recording across two shots (`from` of the second = `from` of the first + its length) makes an `expand` a real match cut.
- **Let some light in.** A dark interface in a dark room is mostly black. Put the brightest picture you have in at least two shots, large, and check the contact sheet from across the room: if most of it is empty, the pictures are too small.
- **Text and picture take turns.** A line, then its proof. When they have to share a frame, put the line on one side with `side: "left"` and the device in `hero-right`, on a track above, and stop the camera.
- **One accent.** One word per line shot at most, and none on some of them.
- **End still.** The end card doesn't drift, and nothing else arrives in its last 1.5 seconds.

## Sound

Music does most of the work, so choose it before placing any effect.

- **A track with character, a build and an ending.** Percussion or a distinctive synth suits a product demo; strummed or picked guitar pulls it towards travel and lifestyle. What fails is the generic: a pad, a wash, a short bed on a loop. Use a song the person has, or ask before making one with `generate_music`. Work out the tempo that puts the camera moves on beats first, name the instruments and one hook, and rule out pads, risers and whooshes. The length and structure asked for may not come back, so cut the result to the film on its beats: sparse to open, the low end in when the product lands, out for the turn, everything for the last stretch.
- **Put its notes on the picture.** `sync` the last chord to the moment the name settles, start on a strong note, and try different tracks until the camera moves land on notes too. When they do, the moves need no sound of their own.
- **Then only sounds with a visible source,** taken from the product's own footage where there is some, starting when their picture arrives: a parcel set down, a door, a coffee poured. Keep them well under the music.
- **No whooshes on camera moves.** The music's beats carry them. Typing is fine when keys are being pressed on screen: the built-in keyboard and mouse sounds are real recordings, so pick the length closest to what's typed and keep it low. A single mouse click is fine at about 0.35. Avoid the built-in pens, paper, scissors, locks and other real objects: those are made by code and sound it.

Aim for a mix near -16 LUFS before export (`review_cut` reports it). Export brings everything to -14, so a mix at -35 gets lifted by 21 dB along with every flaw in it.

## Check the movement

Stills can't show it. Run `motion_strip` on every transition (`into: "<shot>"`) and on each device move (`shot: "<shot>"`), and look for:

- both shots visible through the middle of a transition, and no empty or black frame;
- the change bars rising once and falling away slowly: two humps mean two moves fighting, a tall bar beside nothing means a jump;
- the thing to read already still before it matters;
- the display upright and unobstructed at the moment of an `expand`.

Then `frame` at the end of each hold: is the control readable at phone size, and is there one place to look?

## Gives it away as a template

Shots that could be reordered without anyone noticing. Transitions with nothing in common with what's on either side. An opening line on an empty background. Every device entering the same way. A headline on every shot. Whooshes on cuts. A laptop held for five seconds while tiny things happen on it. Accent colour everywhere. Claims with no shot behind them. When you need something these pieces don't do (the product's own diagram, a number that builds from its real data), write that scene with `write_scene`, import `Stage`, `Type` and `Device` from `@beatsheet/motion`, and keep it in the same room. Most good films in this vibe have two or three such scenes: the pieces are there to save work on the ordinary parts, not to replace the idea.
