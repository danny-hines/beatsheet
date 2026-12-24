# Case: Depth Chart

**The brief.** The title sequence of an invented film, a slow thriller about a survey ship. About 20 seconds, 2.39:1, no narration. Three credits and a title, and a sense of what kind of film is coming. Nothing filmed, generated or downloaded except one piece of music.

**The film.** Black water and one amber light, a ship towing a dashed track. A sonar ping goes out and the seabed shows as thin contour lines. At each ping the ground beside the ship rises into a name, ringed by its own depth contours, and sinks again as the ship moves on. The last one is the title. It goes under, the water closes over it and sends out a low swell, the ship's light goes out, and the chart's symbol for a wreck appears where the ship was. 24 seconds, no cuts.

## What was tried

It won the first time the person saw it. These are the faults we found in our own drafts before showing it:

| Draft | What was wrong | What changed |
|---|---|---|
| Stills | Names took too long to form and were too wide for the frame. Letter edges rippled where they met the water. The small times and roles got lost among the lines. Everything was the same grey | A faster ping, a camera further back, ground that leaves sea level gently, a clear halo behind small lettering, and deeper water drawn bluer |
| First full render | The camera set off and stopped with a jerk between names | The camera's path and the ship's are averaged over a moment of time. The largest change of speed in one frame fell from 6.4 to 1.3 |
| Second | The pings were loud against the music, and the camera started pushing in while the title was still being read | Pings turned down by about a quarter, and the push starts later |

After a few more viewings the person asked for one change: the title's sinking "stops a little too abruptly". Everything about it, the letters, their lines and the light on them, finished within the same moment, and nothing carried on. The ending was redone twice:

| Version | What the person said | What changed |
|---|---|---|
| Rings | The slower settle "looks good", but the rings "don't really look like a ripple" and "bring it back to feeling like a web animation" | The title takes about twice as long to come to rest, and the ship's light goes out 0.4 seconds later. Thin rings were drawn spreading over the water |
| Swell | "Yes, keep it" | No rings. The water itself moves, and nothing is drawn on it: the swell shows only in how it bends the lines, the lettering and the ship's track, and in a faint light on its slopes |

## What seems to have made the difference

**Said by the person:** the surface had to move, and a shape drawn on top to stand for the movement broke the spell, though it was faint and carefully lit. And 3D drawn the way web pages draw it usually looks too crisp, with lighting, shading and edges too hard to be real. This didn't.

**Tested:** we drew two of its frames again with one view each instead of 40. The edges turned jagged, everything was equally sharp from front to back, and in a camera move the lettering stood frozen. The glow, the grain and the dark palette were the same in both, so most of the softness comes from the averaging.

**Our reading, not tested on its own:**

- The credits are made of the film's world. They're land on the chart, so there's no lettering laid over a picture and nothing to fade in or out.
- One event does everything. The ping lights the ground, raises the name and starts the next move, so a viewer knows by the second ping what the third will bring.
- The ending changes what came before. The track that led from name to name turns out to be a ship's last trip.
- Almost everything is dark and cool, and one warm colour belongs to the ship and its sonar. The eye always knows where to go.
- Slow and quiet holds because something small is always moving: the ship, the edge of the ping, the ground.

## How it was made

- One scene, split in four files: every time and place, the drawing, the water, and a thin component. Changing the pace meant changing one list.
- The letters are distance fields added to the height of the seabed, so the lines round them are the same contour lines as everywhere else. The depths printed on the chart are the real depths of that ground.
- Each frame is 40 slightly different views averaged. Each is seen from another point on the lens, at another instant while the shutter is open, and shifted by less than a pixel. That gives soft focus, motion blur and smooth lines together, and the whole film still draws in about 25 seconds on a Mac's graphics chip.
- Letters surface from left to right as the ping passes, in reading order. A name is complete about a second and a half after its ping and stays whole for a little over a second. The title stays for more than two.
- The swell starts from the shape of the letters, as the hollow they leave closes. Each wave length travels at its own speed, as in real water, and the whole surface is worked out from the time alone, so any frame can be drawn on its own. Every view is then bent by the slope of the water in front of it.
- Three things kept the swell believable. The bend is held to one limit for the whole surface, or the picture folds over itself and the letters tear. It starts weak, while the letters are just under the surface. And it dies away on purpose: the camera was moving in, so the same wave looked bigger every second. The ship's light moves 6 pixels up and 10 down at 1920 wide.
- The music has no beat to cut to, so the notes were found instead. It starts after the first ping, which is heard alone. The director's credit lands on a low cello note and the title on the widest swell.
- The ping is made by code and tuned to the music's key. A sonar ping is an electronic tone, so there was little to lose. The hull and propeller are made by code too, kept low, and wind down as the light goes out.
- The ping cues follow the scene's own events, so they moved with it whenever the timing changed.

## Particular to this film

- The title handed over the idea. A film called something else needs its own way for names to belong to its world.
- A chart already has lines, numbers, symbols and lettering on it, so words look at home there.
- The film is invented, so nobody's name had to be a certain size or in a certain order.
- Four pieces of lettering in 24 seconds. Fifteen names at this pace would take about a minute.
- It had nothing to hand over to. A real one has to lead into the film's first shot.

## When to think of it again

- Words that look laid on top of the picture.
- Something slow and dark that has to hold attention.
- Music with no beat.
- An ending that gives the rest a second meaning.
- Atmosphere, with no footage and no budget for any.
- 3D that looks hard and computer-made.
- A big movement that ends too suddenly.
- An effect that looks drawn on top of the scene.
