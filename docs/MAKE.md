# Making new footage

Design notes for making footage that doesn't exist yet (characters, places, clips, voices and sounds), for changing footage you already have, and for how all of it reaches the timeline. Phase 1 of the [order](#order) is built; the rest is plans. [What there was to build on](#what-there-was-to-build-on) lists what existed before it. The reasoning behind beatsheet as a whole is in [DESIGN.md](DESIGN.md).

## The problem

beatsheet can take a folder of footage and cut it to music or a voice. The next step is footage nobody shot: a character you described, the same place from another angle, a clip that runs two seconds longer than the camera did, someone in your footage replaced by someone else.

Most AI video tools start from generating. You write a prompt, get a grid of clips, and only then work out where they go and whether they fit together. Nothing in the tool knows that a clip is the third shot of a 60-second video, that it has to last 3.2 seconds, carry on from the shot before and keep the same cat.

beatsheet starts from the video. You describe it, the agent works out the story with you, and the cut fills with placeholders: one per shot, each with its length, its place and what it's for. Generating is filling those in. Every shot already knows its exact length (from its anchors), its formats, the shots either side, the line it covers and the project's look, so a request aimed at a shot can use all of that, and the result lands where it's needed.

## Principles

1. **The video comes first.** A brief and a structure come before any generating, so every piece is made for a place in the cut.
2. **The shot is the way in.** Most generating starts from a shot on the timeline: a placeholder, a generated shot that needs another take, or a clip that needs changing. The request carries the shot's context, and the results come back as its takes.
3. **Cheap before expensive.** Each shot climbs the fidelity ladder the format already has: idea (a card), board (a still), rough (a fast video model), final (the best one). Stills cost cents and video costs dollars, so the story, the cast and the framing are settled on stills.
4. **Make mode for what isn't one shot.** Characters and places, open-ended exploring and batches get their own mode beside Edit. Both share the Library, the Agent and the same composer.
5. **What you attach decides what you're making.** There's no choosing "image to video" before you start. A prompt alone makes a clip; add a picture and it animates the picture; add the frame before and it continues from it; add a character and it keeps them.
6. **Generated takes are footage.** They're assets like any other, and the look's grade, reframes, effects and cut-outs apply to them the same way. Where they came from is in their provenance.
7. **Changing footage never loses it.** Extending, relighting or replacing someone makes a new version of the shot. The original stays, one click away.
8. **Show every model, and say why one can't be used.** Grayed out with a reason and a way to fix it, never hidden. The studio's picker and the agent's tools read the same catalog, with the same reasons and costs.
9. **Spending is visible.** Every Make button says what it'll cost. The agent works within a budget and asks before going over it.

## A video from nothing

The example: *a 60-second day in the life of my cat, who leaves the house in the morning, lives a life of crime, and comes home to a family with no idea.* An empty project, and no footage.

1. **Brief.** The person writes that in the Brief. The agent asks for what only they have, with a `provide` hand-off: pictures of the cat, and of the family if they're to look like themselves.
2. **Directions.** A `choose` hand-off with two or three takes on the story that differ in angle: a noir heist told in the cat's inner monologue, a silent caper scored like a spy film, a nature documentary that slowly realizes what it's filming. Each is a logline and the arc in a few sentences; the options don't need pictures yet. With `multiple`, each pick becomes its own cut, so two can be tried side by side.
3. **Structure.** The agent writes the beats (12 to 16 for 60 seconds, in acts: morning, the job, home) straight onto the timeline as placeholder shots. Each has its `intent`, a description of what's on screen, a length, and the cast and sets in it (`@cat`, `@kitchen`). It plays as a run of cards, so the pacing can be judged before anything is made. The person reorders and retimes on the timeline and leaves notes ("the crimes should escalate", "lose the bank, it's too much"), and the agent works through them. Locking `structure` says the story is settled.
4. **Cast & sets.** The cast came out of the beats as names and descriptions, with no pictures yet: the cat, the family, an accomplice, the house, the alley, the fish market. In Make, the cat's sheet is built from the person's photos, and the agent makes sheets for the rest, handing off a `choose` for each one that needs a decision. A style entry (photoreal, stop-motion, noir black and white) settles how everything is drawn, shown as the same beat in each style.
5. **Boards.** The agent makes a still for every shot from its cast and sets, at cents each, and the cut plays as an animatic. A note on a shot ("she should be wearing the tiny mask here") gets its still made again. The stills become the start frames for video, so consistency is settled where it's cheap.
6. **Rough, then final.** Each board is animated with a fast, cheap model, and the cut is reviewed as a whole. Then the shots that stay are made again with the best model. The estimate for the whole pass is shown before it starts ("16 shots, 2 takes each, about $14"). The preview always uses the best version of each shot, so the cut is watchable at every step.
7. **Sound.** A score made to fit the structure (or a song the person brings, which can come first instead), with the shots anchored to its bars as a montage's are; sound effects on the hits; and voices for the characters, if they speak.

The person works where it suits them: the story and its timing in Edit, the cast and sets (and any one shot they want to make by hand) in Make. The agent drives the batches between hand-offs, so nobody has to visit every shot.

The stages run in a different order from a footage project's: `material` (the cast and sets) comes after `structure`, because the cast comes out of the story.

## An old film, remastered

The example: home movies made as kids. A fight film shot on a camcorder, with homemade costumes, a backyard for a set, and choreography nobody rehearsed. The goal is the same film, with the same people, lines and structure, made to look as if a studio made it.

The old film is already the structure: its shots, its timing and its lines. So this is [A video from nothing](#a-video-from-nothing) with the board already done. Every shot is a clip shot, and the remaster is its `version`.

1. **Bring it in.** Import the files: DV, MPEG-2 from a DVD, a copy of a VHS tape. Old video is often interlaced: it plays from a deinterlaced copy (ffmpeg's `bwdif`, each field a frame) with square pixels, so fast moves don't comb.
2. **Log it.** Split the file into shots at its cuts (`split_at_cuts`), transcribe the lines (`transcribe`: Whisper here, or a service) and find the people. The transcript is the spine, so the remaster keeps the original's timing, line for line.
3. **Cast from the film.** Each kid is a subject in many shots: Make a character from one, then link their subjects across the film (`seen`). At camcorder resolution a face is a few dozen pixels, so the film alone makes a weak likeness. Photos from the same years (school photos, family albums) make the real references, and people who knew them check the sheet. Then the variants for the remaster: `@me/armor`, `@jake/villain`. Sets work the same way: the backyard becomes `@temple-ruins`, made from frames of the backyard so its layout (the fence where the fight ends) carries over.
4. **Choose how far each shot goes.** There are three levels:
   - **Restore:** upscale, clean up the noise, steady the camera, fill in frames, grade. Faithful and cheap; it's still the real footage. This is `restore`: a version of the stretch, in step with the clip, which its shots show (`content.version`).
   - **Enhance:** the real footage with effects drawn over it, using parts beatsheet already has. Cut out the plastic sword over the whole clip (`cut_out` with "the sword") and a designed scene draws a glowing blade on it. Add sparks, a flash and a shake on each hit, and a sound on every swing.
   - **Remaster:** the shot made again. A motion-transfer model (SCAIL-2, Wan Animate) keeps each kid's movements and the framing, and replaces them with their variant. The set is swapped for its new one, and the frame can be widened from 4:3 to 16:9. The lines stay in sync because the timing never moves, and lip-sync fixes the mouths where a face changed.

   It's a choice for each shot, not a filter over the whole film: the blooper you want to keep real stays restored. Fast fights at low resolution are the hardest thing to hand these models, so some remastered shots will take several tries, and some will fall back to Enhance.
5. **Recut it.** Much of what makes a fight look good is editing and sound, which beatsheet already does: cutting on the hit, a speed change into the impact, a flash frame, a shake, a whoosh on every swing. Bad choreography cut well reads better than good choreography cut badly.
6. **Start with a trailer.** A whole film is a lot of video to make again. Ten minutes is hundreds of shots, and through a service a lot of money. The recipe remasters the best minute as a trailer first, then runs the whole film on the PC over a few nights.

The voices stay their own. The original sound, separated from the hiss and the wind, is the point: `clean_sound` cleans the voices where people talk and leaves the film's music, and a restored or remade shot keeps the clip's own sound.

### Someone who's gone

The same tools make tributes: a late cousin's own films remastered, or a new scene with him in it (a wizard in an old-world battle, a hooded knight with a glowing blade) for his family.

- **The family decides.** For someone who's died, the people closest to him stand in for his agreement, and the cut is theirs to approve. What delights one sibling can be hard for another, so it's worth asking before making it.
- **His real voice.** Rather than cloning his voice to say new things, the agent searches the transcripts of his films for lines that fit the new scene and builds the scene around what he actually said. A cloned voice only if the family wants one, and within the service's rules on cloning.
- **His age.** Variants by age: him at fourteen, as he is in the films, or as an adult, from later photos.
- **Kept private.** Family photos and footage of someone who's died are a good reason to run the models on the PC (see [Running models yourself](#running-models-yourself)). Some services won't take pictures of real people at all.
- **Describe, don't name.** Services often refuse the names and characters of famous films, so the agent describes the look instead ("a hooded knight with a glowing blue blade").

## Prior art

- **Pages over shared media.** DaVinci Resolve splits the work into pages (Media, Cut, Edit, Fusion, Color, Fairlight, Deliver), and the media pool is the same on every page. That's the model for Edit and Make.
- **Story before video.** LTX Studio turns a script into a storyboard of stills before making video, and pulls the characters and objects out of it as Elements that each shot is tagged with. Kling's Elements and Google Flow's Ingredients are reusable references too.
- **Generating inside the edit.** Premiere's Generative Extend: drag a clip's edge past the end of its footage and it makes the missing frames. There's no prompt; it's an edit, not a request.
- **Prompted edits to real footage.** Runway Aleph (new angles, relighting, adding and removing things), Luma's Modify and Kling O1 change a clip from an instruction. Wan 2.2 Animate replaces a character and keeps the motion.
- **Node canvases.** Figma Weave (once Weavy), Freepik Spaces, Krea Nodes and ComfyUI wire models together as a graph. In beatsheet the agent wires the steps together, so there's no graph.
- **Many models in one picker.** Krea and Higgsfield put dozens of models in one picker, some of them gated by plan and credits.

## What there was to build on

Before phase 1:

- **A generated shot.** `ShotContent` has `kind: "generated"` with `prompt`, `take`, `takes`, `provider`, `model` and `refs` ([types.ts](../packages/schema/src/types.ts)). It's validated, and it plays its take through the same picture path as footage, with the project's grade. Nothing makes one yet. [examples/lisbon-montage](../examples/lisbon-montage/project.json) shows the intended shape, with two Kling takes from fal.
- **Provenance.** Every asset has `provenance`: `source`, `provider`, `model`, `prompt`, `seed`, `refs`, `costUsd` and `createdAt`. Nothing sets `seed` or `costUsd` yet.
- **Services.** [services.ts](../packages/engine/src/services.ts) checks keys for fal, ElevenLabs, Gemini, Meta, Tein, OpenAI, OpenRouter, Runway, Higgsfield and Replicate, and says which capabilities each one unlocks (Replicate none yet: nothing in the catalog runs on it). Runway makes video and stills since 21 November 2026 ([runway.ts](../packages/engine/src/runway.ts)), Higgsfield video and stills since the same day ([higgsfield.ts](../packages/engine/src/higgsfield.ts)), and OpenRouter video and stills since 26 November 2026 ([openrouter.ts](../packages/engine/src/openrouter.ts)); all three are written from the services' docs and not yet run against them. Only voices, music and sound effects (ElevenLabs, Kokoro, the system's own voices) and cut-outs (SAM, Apple Vision) are actually made today.
- **Gray with a reason.** Settings → What it can do (`Abilities` in [Setup.tsx](../apps/studio/src/components/Setup.tsx)) dims the capabilities that aren't set up and says what would unlock each. Elsewhere, unavailable things are hidden instead.
- **Install cards.** The SAM and Kokoro cards (install, progress, log, ready or why not) and the agent cards are the pattern for anything that runs locally.
- **Subjects.** Faces, people and things found in a clip, with stable ids, followed by effects and reframes. Joining only works within one file.
- **Jobs.** A map in memory in [http.ts](../packages/engine/src/http.ts), with progress the studio polls. It's lost on restart. MCP tools run to the end before they return.

Gaps that matter here: the agent can't see what's connected (no tool lists services or capabilities), there's no way from the Library to the timeline except through the agent, and nothing identifies the same person across files.

## Two ways in

### From a shot, in Edit

Select a placeholder or generated shot and Inspect shows:

- its takes, as a strip of thumbnails that play on hover; clicking one makes it the shot's `take`
- the prompt, with characters and places as chips
- the model: Auto, or one you picked
- **Make 2 more · ~$1.40**
- **Open in Make**, which takes the shot along as the target

A placeholder becomes a generated shot when its first take is made, and its `description` is the first prompt.

From the shot, the request knows:

- **Length.** The resolved duration plus a short handle each side (half a second), rounded up to a length the model makes, so the shot can be retimed later (a re-read line, a moved beat) without another take. The shot trims the take with `in`, like a clip.
- **Format.** The cut's first format by default. The other formats reframe the take the way they reframe footage. Per-format takes are an option when a reframe loses too much.
- **Continuity.** The last frame of the shot before can be the start frame, and the first frame of the shot after can be the end frame.
- **Words.** The narration line or lyric the shot covers, offered as a starting prompt.
- **The look.** Its colors and description, as a hint. The grade is applied afterwards, as it is to footage.

Clip shots get a **Change it** menu instead (see [Changing footage](#changing-footage)).

### Make mode

A switcher in the top bar, beside the cut menu: **Edit · Make**. The hash carries it (`#project/cut/make`).

- **Left:** the Library as it is, with **Cast & sets** at the top.
- **Middle:** Make's own pages, **Shots · Cast & sets · Made**, and whatever is selected opened large over them. Nothing in Make opens in Inspect: the panel on the right is the agent and the notes, and folds away to give the middle the room.
  - **Shots** is the cut as the shots still to be made, a card each in the cut's order: the take the cut shows (playing under the pointer) or, for a shot with none, what it's to be; its length, how far along it is, and how many takes it has. Buttons at the top make a pass over every shot that needs stills, roughs or finals, priced per model first.
  - **A shot** opens as a page: the take being looked at, large; every take under it in a tray, the one the cut shows ticked; and the prompt, the kind of take, the model and the Make button beside it. Looking at a take doesn't change the cut; **Use this take** does. With **Keep a blockout's camera** ticked (offered when the project has another cut made only of designed shots), the blockout plays beside the take: the stretch picked, in the format closest to the take's shape, which is what the engine renders and sends (`blockoutStretch` in the schema, [Blockout.tsx](../apps/studio/src/components/Blockout.tsx)). The button's cost counts its seconds, and **Play both** runs the take and the blockout from their starts together. The shot keeps what its take followed (`camera`), so the next one follows it again.
  - **Cast & sets** is a card for each member, by kind, with what each still needs. One opens across the page, its steps two abreast and its pictures large enough to judge a face by.
  - **Made** is everything made, a row per request, with what was made from a take nested under it; filters show one kind. A take opens as a page: the picture large, what was asked for, and Vary, Animate or Continue, and Use in.
- **Foot:** the composer, docked: the prompt, the cast as chips, the picture a clip starts from (drop one on it), then stills or video, how many, the model and what it's for. Under it, the queue: what's running, and what's been spent today and in this project.

Opened from a shot in Edit (Open in Make, or the Edit · Make switch with the shot selected), Make shows that shot's page. The composer's **For** aims a request at a shot, and results go to that shot's takes as well as to Made; left on the Library, they're loose. Use in (on a take), dropping a picture on a shot's card, and dragging from the Library onto the timeline are how loose results get used.

As built: the model is picked from a list that says, for each one, where it runs, what it costs and how long it takes, and for the ones that can't be used, why and where to change that ([Takes.tsx](../apps/studio/src/components/Takes.tsx)'s `ModelPicker`, in Inspect too). The pages are [Make.tsx](../apps/studio/src/components/Make.tsx), [MakeShots.tsx](../apps/studio/src/components/MakeShots.tsx) and [MakeCast.tsx](../apps/studio/src/components/MakeCast.tsx); a cast member's page and a file's page are the same components Inspect shows in Edit (`CastView`, `AssetView`), laid out wide. A picture dropped on a picture track goes into the placeholder or made shot under it, or in as a clip after the shot there ([place.ts](../apps/studio/src/place.ts)).

## Cast & sets

Characters, places, props and styles that every cut shares, like the footage and the look. ("Scene" already means a designed, coded shot in beatsheet, so places are sets.) A set is one place a shot happens in, so the house might be three: the kitchen, the porch, the cat flap.

### Ways to start one

Every way leads to the same kind of entry. The only difference is what it starts with.

- **Right-click a photo or clip in the Library:** Make a character, Make a set, Make a prop, or Add to one that exists (`@cat`, `@kitchen`…). On a clip it uses the frame under the playhead, or frames from across the clip: a slow walk around the kitchen gives a set many angles at once.
- **Right-click a subject** (a face, a person or a boxed thing, in Inspect's subjects or on the picture): Make a character from it, or Add to `@cat`. This links the subject to the entry, which is also how someone is the same person across files: each file's subject links to the entry, rather than tracks being joined across files.
- **Right-click the picture in the player:** Make a set from this frame.
- **From the story.** When the agent writes the structure, everyone and everywhere in it becomes an entry with a name and a description, and no pictures yet.
- **New, in Cast & sets:** from a description alone, or by picking references from the Library.
- **Ask the agent** to make the cast from your photos. It looks through the Library, groups what it finds (14 photos of a cat, 6 of you, 9 of the house, 4 of the street) and hands off a `choose` with the entries it proposes, any of which you keep.

The Library has no right-click menu yet and selects one thing at a time; the timeline's note menus are the pattern for one. Starting from one photo and using Add to on the others works without selecting several at once, which can come later.

### What making one does

Make a character makes the entry straight away, with no dialog in the way, and opens it: in Inspect when you're in Edit, so you stay on the timeline, and full size in Make. Then, in the background:

1. **Finds the subject.** In a photo of you holding the cat, the subjects found in it show as boxes and you click the one you meant. With SAM set up, a prompt ("the cat") does it. A set takes the whole picture, or a box drawn on it.
2. **Cuts it out.** Each reference becomes a cut-out of just the subject (`cut_out`), so a model isn't handed the sofa along with the cat. A set can have its people taken out instead, so it's an empty place.
3. **Describes it.** A short, specific description written from the pictures: "orange tabby, white chest and paws, green eyes, a notch in the left ear". It goes into every prompt, so it's worth being exact, and you can edit it. It's a single call to a vision model (Gemini or OpenAI, with their key), or a note for the agent.
4. **Offers a sheet.** A clean set of views on a plain background, made by an image model from the references. A character's has three panels: a close-up of the head and face, the body from the front cropped at the neck, and the back. The face shows once, so a model isn't given several to choose between (a tip from Seedance workflows, where the sheets go straight to the video model). A set gets a few angles and the details that matter. Video models keep a character best from a sheet like that. The button shows the cost ("Make a sheet · ~$0.15"). Still models draw faces differently, so the sheet can come from several at once to compare: tick the models under the button and each makes its own (`models` on `generate`, for the agent). Every made picture is marked with the model that made it.

**A character in four steps.** Inspect settles each look of a character in order, each step ticked once it's done. **Face**: which of their photos the face comes from (`faces`; by default their own photos, for a look the plain one's chosen portrait). **Wardrobe**: what they wear, in words (`wears`, or a look's `about`) and pictures (`wardrobe`): a costume photo dragged in, or **As they wear it in a photo**, which cuts one of their photos below the face (`wardrobe_from_photo`), so the clothes come without a second face. **Portrait**: head and shoulders (`portrait: true`), made from the face photos and the wardrobe; the first becomes the chosen `portrait` and the rest wait under Other portraits (`portraits`), to look at large and choose with **Use this one**. **Sheet**: made from the chosen portrait and the wardrobe, chosen the same way (`sheet`, `sheets`). The person judges likeness. A person's own photos are only what portraits are made from, never what boards get. The Galileo remake settled this: the photos were from 2004, a few hundred pixels across, with different hair in each, and none of them showed the costume's fake beard.

**What models get.** A character is given its chosen sheet, else its chosen portrait: one picture, one face, which also leaves room in a model's reference slots for the place. `about` is who they are (face, hair, build) and is read with what they wear. Pictures from before the steps (`images`) are given until a portrait or sheet is chosen, and Inspect asks what each one is. Places, props and styles keep three slots of `images`, given in order, and `kept` beside them.

References and a description together ("my cat, as a noir detective") make a **variant**: the same character in another outfit or state (a tiny mask, soaked from the rain), or the same set at another time (the kitchen at night). A variant keeps its entry's description and adds to it, so `@cat` and `@cat/heist` stay the same cat. Inspect calls them **looks**, chips across the top of the cast member with how many shots use each, and opens on the one used most. Each look has its own steps. Models are given a look's own chosen picture, never mixed with the plain one's (other clothes, other hair), and the plain one's while it has none. A look that only adds something (blood, rain) needs no portrait of its own: its sheet is made from the plain look's chosen portrait, with what's different in every view. A look that changes the face (a fake beard, a hat, makeup) gets its own portraits first. A look is for someone seen more than one way; **Merge into Plain** makes a look the only one (`mergeLook`): every shot, placeholder and take that names `@galileo/old` names `@galileo`, the look's chosen portrait and sheet become the plain one's, and the plain one's join the others to choose from. Galileo's showed why: its two costume pictures had different beards, and nothing had settled which was his.

### The entry

```jsonc
"cast": [
  {
    "id": "cat",
    "name": "The cat",
    "kind": "character",                                     // character | place | prop | style
    "about": "Orange tabby, white chest and paws, green eyes, a notch in the left ear",   // who it is, in every look
    "seen": [                                                // where it is in the project's own media
      { "asset": "IMG_0412", "subject": "object-1" },
      { "asset": "IMG_0419" },                               // the whole picture
      { "asset": "garden.mov", "subject": "object-2" }
    ],
    "wears": "A red velvet cape",                         // what it wears in the plain look
    "faces": ["IMG_0412"],                                 // the photos the face comes from (default: all its own)
    "wardrobe": ["cape-photo"],                            // pictures of what it wears
    "portrait": "cat-portrait", "portraits": ["cat-portrait-2"],   // the chosen portrait, and the others made
    "sheet": "cat-sheet", "sheets": ["cat-sheet-2"],              // the chosen sheet (what models get), and the others
    "variants": [{ "id": "heist", "about": "Wearing a tiny black eye mask", "sheet": "cat-heist-sheet" }],   // a look, with its own steps
    "voice": "elevenlabs:…"                                  // characters only
  },
  { "id": "me", "name": "Me", "kind": "character", "seen": [{ "asset": "IMG_0920", "subject": "face-1" }] },
  { "id": "kitchen", "name": "The kitchen", "kind": "place", "seen": [{ "asset": "kitchen-walk.mov" }] }
]
```

The sheet and the cut-outs are assets like any other, with provenance pointing at the references they came from. A Library item an entry uses says so ("In @cat"), the way a subject used by an effect already does.

### Real and made, together

Because `seen` points at real media, the agent can use real footage where there is some and make only what's missing. The cat on the porch is a clip you shot; the cat breaking into the fish market is made from a sheet built from the same cat, so they match. A made shot can start from the last frame of a real one (`start: "prev"`), and the grade goes over both. A set made from photos of your street means the cat walks down your street, not just any street.

### In prompts

In a prompt a cast member is `@cat` (or `@cat/heist` for a variant), shown as a chip. Models take references differently: some take four images, some one, some none. When a model can't take the references, Auto goes through a start frame: an image model makes a still with the cast in it, and the video model animates that. Then any model that can animate a picture keeps the character.

A still is given each cast member's main picture, then their next ones while the model has room, up to three each (`castPictures`): the characters first, then props, places and the style. The first Nano Banana takes four pictures, so two people get two each; GPT Image and Muse Image take ten. Nano Banana 3.0 and 2.1 take up to fourteen on API routes. The Antigravity plan takes up to three. A variant gets its own pictures only, so `@cat/heist` gets the masked cat and never the plain one; with none of its own, it gets the plain one's. The prompt says whose they are ("Reference pictures, in order: 2 pictures of the cat, the alley"). Clips get no cast pictures: they start from a board, which already has the cast in it, and the cast is described in words. MiniMax H3, Wan 3.0 and Seedance 2.5 take references without a board, and only when a request names them (`refs`).

### Style

What everything is drawn in is a choice, not a default to fight: photographed, hand-drawn, stop-motion, a comic book. A style is a cast entry of kind `style` (a name, an `about` the model reads, and maybe a picture), and the project's look names the one made shots are drawn in (`look.style`). Sheets and boards follow it without each prompt saying so; with none set, they're photographs. A cast member drawn unlike the rest, like a cartoon cat in a photographed street, has its own `style`, which its sheet is made in and its description carries into every board. The studio offers presets (Photographic, Hand-drawn, 3D animated, Stop-motion, Watercolor, Comic book, Film noir) that become style entries when picked. Set the style before making sheets: boards follow their sheets, so a sheet drawn in the wrong style makes the cast look pasted into the world.

A character's `voice` reads their lines. `Line` gets `speaker` (a cast id): that character's voice reads the line, and lines without one use the cut's voice. A line's fingerprint (`lineState`) uses the voice it resolves to, so changing a character's voice re-reads only their lines.

Making a character from a real person, or putting someone into footage, is for people who've agreed to it. Each service's own rules apply on top, and a model that won't take pictures of real people shows that as its reason for being grayed out.

## The composer

One composer, compact in Inspect and full in Make. What's attached decides what it makes:

| Attached | Makes |
|---|---|
| A prompt alone | A clip from the prompt (or a still, when making images) |
| A picture | That picture, animated |
| The frame before or after | A clip that starts or ends there |
| Cast and sets | A clip that keeps them |
| A clip | That clip, changed |
| A clip and a voice line | That clip, lip-synced |

The model list then shows what can do it.

Also: how many (2 by default), length and format, and under More, seed and resolution. The Make button shows the estimate: "Make 2 · ~$1.40 · ~2 min".

## Changing footage

Verbs on a clip shot, from Inspect's Change it menu and from the timeline:

- **Extend.** Drag a clip shot's end (or start) past its footage. The missing part shows hatched, with **Extend with AI**. The anchors already say exactly how much is missing. The extension is its own asset, made from the frames next to it, and the shot plays the footage and then the extension: `extend: { after: "<asset id>" }` on the clip. Removing the field puts it back.
- **Relight, new angle, restyle, remove.** A short prompt each, sent to a model that edits video. A note with a frame region drawn on it ("take this sign out") is already the right request for a removal, so the agent can do these from a batch.
- **Replace someone.** Pick a tracked subject, then a cast member. The subject's boxes are what swap models want as a mask.
- **Lip-sync.** A shot of a character and the voice line it covers.
- **Widen.** 4:3 to 16:9, or a vertical shot to landscape: the model fills in the sides.

Each makes a derived asset (its provenance `from` says which footage and which range), and the clip shot plays it in place of its footage: `version: "<asset id>"`. Clearing `version` goes back to the original. The derived asset covers the same source time, so moments and `sync` still line up. Effects that follow a subject keep working after a relight or a restyle (the picture's geometry is the same), but need the subject found again after a new angle or a replacement.

Models that edit video take limited lengths. When a shot is longer, the reason says so and offers to split it.

### Repairing or widening a clip with LTX 2.5

Use `ltx_clip` on fal when the performance already works. Both modes default to a free preview. Check the frame count, actual range, dimensions and estimated USD. Times here are **seconds in the selected source asset**. The end is exclusive. Leave the shot’s timeline anchors in place.

For [Shot Edit](https://fal.ai/models/lightricks/ltx-2.5/shot-edit/api), extract a frame with `still_from_clip`, correct it and check the edited still. Provide 1–10 image asset IDs on distinct frames with the same aspect as the source. The upload uses at most 241 frames at 20–30 fps. This example changes a cup over five seconds. The edited frame is at 13 s in the source and 1 s into the upload.

```json
{"project":"cafe","asset":"counter","mode":"shot-edit","from":12,"to":17,"resolution":"1080p","keyframes":[{"asset":"cup-blue","time":13}],"prompt":"Make the cup blue. Keep the hands, reflections and camera motion unchanged.","preview":true}
```

For [Reframe](https://fal.ai/ltx-vfx), try a crop first. When that would lose a speaker, fill the space around the original picture for up to 60 s. Choose the output aspect and where the source sits in the new frame.

```json
{"project":"cafe","asset":"counter","mode":"reframe","from":12,"to":17,"aspect":"9:16","anchor":"center","resolution":"1080p","preview":true}
```

To run a reviewed request, repeat it with `preview: false`. This uploads the selected picture and any edited stills, waits for the result, and restores the source audio locally. Repeat an interrupted request with the same arguments to resume a saved job. Compare the returned version with the source before setting `content.version` on an unlocked clip shot covered by that range. No shot changes automatically.

In Studio, open the original video under **Media**, set In and Out, then choose **LTX 2.5 → Reframe or edit from a still**. Shot Edit takes one corrected still in this panel. Use the tool for multiple keyframes. Check the estimated price before choosing **Make version**. To compare generators, open **Make → Create → Video** and choose a route marked **Trial**. **Restyle** also offers a model picker once you describe a change.

## Models

### Operations

A short, fixed list of what can be asked for. The verbs above are presets of these (a prompt template and a preferred model), not more operations.

- `image`: a still, from a prompt and references
- `edit-image`: a still, changed by an instruction
- `video`: a clip, from a prompt, start and end frames, and references; or one that copies the movement in a stretch of another clip onto the people in its start frame (`drive`); or one that lip-syncs (`speech`): its start frame made to say the shot's voiced lines, or with `clip`, the mouths in a clip changed to say them; or one that keeps another clip's camera (`camera`): a stretch of a clip, or of a cut drawn as a blockout (a grey set, a striped stand-in for each person, the camera's move), which is rendered when the take is made and sent as Seedance 2.5's reference video, through Tein (`reference_video`), fal (`video_urls`, `@Video1` in the prompt), Higgsfield (`video_urls`), Runway (`references`), or OpenRouter (`input_references` `video_url`, staged to a temporary HTTPS URL via a connected fal, Higgsfield or Tein account since OpenRouter rejects inline video data URLs). The take keeps the move, the framing and where the cuts fall, and is made from reference pictures, not a start frame. Both bill the clip's seconds too, each at its own rate (`price.camera` on the route)
- `extend`: more of a clip, before or after
- `edit-video`: a clip, changed by an instruction (relight, angle, restyle, remove)
- `swap`: a clip with a subject replaced by a cast member
- `restore`: a clip or still made sharper and cleaner (upscaled, denoised, steadied, more frames)
- `isolate`: voices separated from noise and music
- and the ones there are already: `voice`, `music`, `sfx`, `segment`

### The catalog

Data, curated by hand: a short list of good models for each operation, not a mirror of everything a service offers. Each entry says what the model takes, what it makes, and which routes run it:

```ts
{
  id: "kling-3",
  label: "Kling 3",
  ops: ["video", "extend"],
  takes: { start: true, end: true, refs: 4 },
  lengths: [5, 10],                  // seconds it makes
  aspects: ["16:9", "9:16", "1:1"],
  sound: true,
  routes: [
    { via: "fal", model: "…", usdPerSecond: 0.07 },
    { via: "kling", model: "…" },
  ],
}
```

(The ids and prices are placeholders.)

A route is where a model runs: fal, OpenRouter, Replicate, Runway, Higgsfield, Tein, Gemini, OpenAI, Meta, ElevenLabs, a signed-in agent plan, or `comfy`, a ComfyUI workflow run on this machine, another machine or RunPod (see [Running models yourself](#running-models-yourself)). Every connected service is ready at once—dropping in keys or signing in to plans makes all of their models available without switching an active provider. In Settings → Making (`make.provider` in settings, `preferredProvider` in the engine), the person can optionally set a preferred service for stills or video to guide Auto and break ties when a model runs in more than one place (for example, to burn prepaid credits on one service first); left unset, Auto picks the best model in catalog order and the cheapest or free route (with `comfy` free on the person's own card). The agent and picker can specify any ready `via` route per shot. Each route has an adapter per input shape, so a new model that takes the same inputs as one already there is a catalog entry, not code.

The catalog and the fit check are pure, so they live in `packages/schema`, shared by the studio, the engine and the MCP server, with tests like the resolver's. Routes, keys, balances and adapters belong to the engine.

### Why a model can't be used

For a given request (an operation, its inputs and the target shot), each model gets one answer:

```ts
type Fit =
  | { ok: true; route: string; usd?: number; seconds?: number }
  | { ok: false; why: Why };

type Why =
  | { kind: "fit"; reason: string; fix?: "split" | "drop-refs" | "via-start-frame" } // "Makes up to 10s; this shot is 12.4s"
  | { kind: "connect"; services: string[] }                // "Runs on fal or Replicate"
  | { kind: "install"; what: string }                      // "Download 3 model files (26 GB) for ComfyUI on this PC"
  | { kind: "funds"; balanceUsd: number; needUsd: number } // "fal has $0.40; this is about $1.20"
  | { kind: "policy"; detail: string }                     // "Won't take pictures of real people"
  | { kind: "failing"; detail: string };                   // key refused, service down
```

Fit is checked first, because connecting a service won't help a model that can't make the shot. A model whose service won't draw real people (`refusesRealPeople`: Seedance 2.5, Gemini Omni Flash) doesn't fit a request with one in it: a character made from the person's own photos or clips (`realPeople` on the request, from `realPeople` in make.ts). A route can say it draws them all the same (`realPeople` on the route: Seedance 2.5 through Tein), and then a request with one runs only there: once Tein is connected it works automatically without switching providers, and otherwise it asks for Tein to be connected. A route's `note` says such things in a sentence, to the person in the model picker and to the agent in `list_models`. Each reason has a button when there's something to do: Add a key opens Settings → Media services, Install opens the install card, Split splits the shot.

The picker groups them:

1. **Ready:** fits, and can run now.
2. **Needs a key or an install:** fits; collapsed, with the reason on each.
3. **Doesn't fit this:** collapsed, with the reason on each.

### Auto, and choosing

**Explicit fal routes.** `manualOnly` routes appear among ready choices but never win Auto, even with fal selected as the preferred service. MAGI-2 on Higgsfield stays eligible. Use `plan_generation` to compare a sample, then send only the chosen `model`, `via` and `count` with the same inputs to `generate`. The [December model notes](MODELS.md#december-13-2026--new-fal-options) give list prices.

```json
{"project":"cafe","shot":"push","op":"video","via":"fal","models":["magi-2","happywan","flux-3.1-fast","flux-3.1"],"camera":"blockout","includeCastRefs":true,"quality":"final","count":1}
```

- For **HappyWan Standard**, use references or a locked opening and/or landing. A lone `end` is enough. [Native extension](https://fal.ai/models/alibaba/happy-wan/extend-video/api) uses `extend: { asset: "take" }` with video inputs only and returns just the new segment. The tail and output both count toward cost. Use `restyle_clip` with `model: "happywan"`, `via: "fal"`, `use: false` and `estimate: true` to price a [native edit](https://fal.ai/models/alibaba/happy-wan/edit-video/api). Check coverage and sync before using it. [Alibaba documents](https://www.alibabacloud.com/help/en/model-studio/happywan-video-generation-api-reference) that an edit can finish about 0.2 s early.
- For **FLUX 3.1**, inspect the picture order after packing. Video and audio reserve space in an eight-reference budget. A face and outfit may share a picture. A locked start excludes references. Fast and Quality are separate model IDs and each supports both rough and final delivery.
- For **MAGI-2**, specify `model: "magi-2", via: "fal"` to use the new route. Both providers charge only for the generated seconds.

Auto respects your preferred provider and picks the first ready model in [catalog order](MODELS.md). Nano Banana 3.0 leads for stills, H3 Max Turbo for roughs and H3 Max for finals. A model with no tier (Wan 3.0, Kling 4.0, Seedance 2.5, Gemini Omni Flash) makes both, its roughs smaller and cheaper (`finalPerSecond` on a route is a final's price), so it's in both lists where the catalog puts it. Copying movement with no graphics card for SCAIL-2 goes to Kling Motion Control on fal, which is sent the board and the stretch of the clip cut at about 720p. Lip sync goes to H3 Max Lip Sync to make a board talk, and to Kling Lip Sync (roughs up to 10 seconds, LatentSync past that) or sync-3 (finals) to change the mouths in a take; what's said is the cut's voice where the shot plays, laid on silence as a WAV, and the take comes in silent. Picking a model overrides Auto for that request. A project can pin a model for an operation, since mixing models across shots changes how they look, and the agent keeps to the pin. Every take records its model, so "Try this in Veo" on a take is one click.

## Running models yourself

Open-weights models (Wan, LTX-2, SCAIL-2, Qwen-Image, Flux) can run on your own graphics card or a rented one instead of through a service. That can be much cheaper, it's private (photos of your family never leave the machine), and sometimes it's the only way: an open model often runs in ComfyUI the day it's released, before any service hosts it. What it costs is setup and, on most home cards, time.

**What's built so far.** The `comfy` route, driving a ComfyUI that's already running, on this machine or the network, connected in Settings → Making the way a key is. [comfy.ts](../packages/engine/src/comfy.ts) has seven workflows on it:

- **SCAIL-2** and **Wan 2.2 Animate** copy the movement in a stretch of a clip (`drive` on the request and on the generated shot) onto the people in the shot's board. It's how a fight, a dance or a stunt gets made without asking a service to draw people touching: someone acts it out (or it's in the original footage), and the board says who they are and where. SCAIL-2 tells people apart (two at once, props); Animate follows one person's skeleton and face.
- **Wan 2.2** (the 14B, fp8, 4-step LoRAs for roughs) from a board, as a second route for the Wan 2.2 already on fal, with its own shorter limit (`lengths` on a route: 5 seconds here, 10 on fal).
- **Wan 2.2 5B** from a board: the small one, fp16, and the only one a Mac can run itself.
- **MiniMax H3** (pruned INT8 with the NVFP4 text encoder, 20 steps for finals, the 8-step turbo LoRA for roughs) from a board, and an end frame when there is one, as a second route for the MiniMax H3 on fal. It makes 5 to 15 seconds on its own 17k+5 frame grid at 24 a second, with its own sound, which the take keeps. ComfyUI has its nodes built in (0.39); it wants an NVIDIA card with about 24 GB. Its references (up to 9 pictures) go only to fal for now.
- **FLUX 3 Image Klein** (Black Forest Labs' distilled 5.6B in INT8, 16 steps) makes stills: boards and sheets from the prompt and up to 10 reference pictures, each on its own `STUDIO_REF_IMAGE_<k>` node (the ones a still isn't given come out), in the shape asked for at about 1.5 megapixels. Each reference goes up whole (upright, transparency on light gray) and the workflow takes it at about a megapixel. It's a `still` workflow, shipped in one profile (full), and needs ComfyUI 0.41 or later and an NVIDIA card with about 12 GB. BFL shares the weights only with people who accept the FLUX Kommunity License on Hugging Face, so Settings fetches them with the person's Hugging Face token (the one SAM 3.1 uses); what it makes can be used commercially by anyone under $5M a year.
- **InfiniteTalk** (MeiGen, Apache 2.0) makes a board say a line: Wan 2.1's 480p image-to-video with InfiniteTalk's single-speaker patch, a wav2vec2 audio encoder and the 6-step distill LoRA, on ComfyUI's own `WanInfiniteTalkToVideo` node (its template, `video_wan2_1_infinitetalk`). It's a `speech` workflow: the board and the sound go in (`STUDIO_AUDIO`, a `LoadAudio`), 81 frames at 25 a second and then 72 more per chunk, up to five (14.7 seconds), each chunk carrying on from the last 9 frames of the ones before. A chunk makes those 9 frames again, so they come off before the chunks are joined (ComfyUI's template leaves them in, which repeats a third of a second at every join and pulls the mouth off the sound). It ships in one profile (fast): 480p with the LoRA is how ComfyUI ships it. It needs about 22 GB of new files (the Wan 2.1 480p model, the patch, the encoder) beside the Wan text encoder, VAE and LoRA the other Wan workflows have, and an NVIDIA card with about 16 GB. It hasn't made a take on the 4090 yet.

A route can take less than the model does elsewhere (`takes` on a route): Wan 2.2 on your card takes no end frame, so an end frame sends it to fal, and MiniMax H3's references go to fal. The workflows ship in `packages/engine/comfy` as ComfyUI API exports whose nodes are titled `STUDIO_*` (the picture, a picture to end on, the clip, the seed, the size, the length, the prompt, one output per chunk count; an end picture left empty comes out of the workflow, with the input it fed); an export of your own with the same name in the `comfy` folder beside beatsheet's settings takes their place. Roughs use the fast workflow at a smaller size, finals the full one. For one that follows a clip, the picture and the stretch (with up to half a second either side where the clip has it) are fitted to the board's shape, the clip held out to whole chunks, and the take trimmed back; for one that says something, the same with the sound held out with silence; from a picture alone, the length is at least what was asked, on the model's frame grid (Wan's fours plus one, H3's seventeens plus five). beatsheet makes the prompt id and saves it with the job before sending, so a restart follows the same render, and a ComfyUI that restarted is sent the saved prompt again.

**What runs where.** Each workflow says what it needs: an NVIDIA card with about 16 GB for the fp8 ones (fp8 doesn't run on Apple's chips), about 24 GB for MiniMax H3 and about 12 GB for FLUX 3 Image Klein, and for the 5B an NVIDIA card with 12 GB or a Mac with about 32 GB. Connecting ComfyUI records what it runs on (from `/system_stats`) and what each workflow is missing there (nodes, with the pack that has them, and model files); the fit check turns those into a reason per model, as the endpoint's `Unusable`: `machine` (the model's in "Can't make this": "Needs an NVIDIA graphics card…, and this computer has Apple M3 Pro") or `install` (something to set up). With nothing connected, this computer is checked instead, so a laptop with no graphics card it could use says so and points at the ComfyUI on another computer, and a Mac is told which one it could run itself. Every model file the shipped workflows name is listed with its size and SHA-256 (`MODEL_FILES`), so a ComfyUI on this computer (its `/internal/folder_paths` exist here) gets them fetched into its own folders, 8 connections at a time, checked, and resumable. Node packs aren't installed (ComfyUI Manager does that, and restarts ComfyUI); a ComfyUI on another machine is told what to fetch there. Progress is by polling `/api/jobs`; there's no websocket, no RunPod and no speed estimate from past runs yet.

### ComfyUI as the runtime

beatsheet doesn't write a worker for each model, as it did for SAM. New open models get ComfyUI support at release or soon after (SCAIL-2 shipped with built-in nodes), so ComfyUI is the runtime, and beatsheet drives it through its HTTP API:

- `POST /prompt` with a workflow in ComfyUI's API format, then progress over its websocket and the result from `/history/<id>`
- inputs uploaded to it, and outputs downloaded into `made/` and added with `add_asset` as usual
- `/system_stats` for the card and its memory, and `/object_info` for which nodes are installed

SAM, Apple Vision and Kokoro keep their own workers: they're built, and they work.

### Where it runs

The same workflow runs anywhere ComfyUI does, so a route through ComfyUI is a workflow plus a host:

- **This machine.** A ComfyUI that's already installed (the desktop app or a portable one), found where it usually listens, or one beatsheet installs in its own folder (`%LOCALAPPDATA%\beatsheet\comfy`, the way SAM 3.1 is installed, with its own Python). The person's own has their nodes and models already; beatsheet's own is pinned to a version its workflows are tested with. The card comes from `gpu()` in [sam-cuda.ts](../packages/engine/src/sam-cuda.ts), or from the Mac's chip and memory, where video is slow enough that the fit check usually says so.
- **Another machine.** Any ComfyUI by its URL: a box on the network, or a RunPod pod. ComfyUI has no sign-in of its own, so the URL is kept like a key, and beatsheet warns when it's open to anyone.
- **RunPod serverless.** An endpoint running RunPod's worker-comfyui. It bills by the second while it works and scales to nothing when idle, so the first job after a quiet spell waits for a cold start. Requests have size limits (10 MB for `/run`), so big inputs go up as URLs, and videos come back through a bucket (S3) rather than in the response. Model files live on a network volume attached to the endpoint.
- **A RunPod pod** is another machine that bills by the hour, idle or not. With the RunPod key, beatsheet starts it for a batch and stops it after.

Settings gets a pane for these (This PC, RunPod, other machines), with a card for each in the style of SAM's and the agents'. Other hosts (Modal, Vast.ai, Comfy Cloud) can fit the same shape later.

### Workflows in the catalog

A route through ComfyUI names a workflow file kept with the catalog:

```ts
{ via: "comfy", workflow: "scail2-replace" }
```

The workflow carries what it takes to run it and to check it:

- **Slots:** which node inputs are the prompt, the start frame, the references, the source clip, the length, the size and the seed, and which node is the output.
- **Needs:** node types (built in for SCAIL-2; custom nodes pinned to a commit when not), and model files with their folder, size, hash and where to get them.
- **Variants** by precision (fp16, fp8, GGUF), each with the graphics memory it needs.
- **Speed:** seconds of work per second of video at each size, for a few classes of card, replaced by the machine's own numbers once it has run them.

**Bring your own.** A workflow exported from ComfyUI becomes a model when its nodes are titled with slots (`beatsheet:prompt`, `beatsheet:image`, `beatsheet:video`, `beatsheet:output`) and you say which operation it does. It shows in the picker like any other, marked as yours. That covers whatever's new before the catalog has it.

### Ready, or why not

A route through ComfyUI gets the same kinds of reason as any other, each with its button:

- "Needs 20 GB of graphics memory; this card has 12 GB" (the GGUF variant, or RunPod)
- "ComfyUI isn't running" (Start)
- "ComfyUI is older than this workflow" (Update)
- "Missing 3 model files, 26 GB" (Download, after checking the disk has room)
- "Needs the X nodes" (Install, at the pinned commit)
- "Needs a Hugging Face token" for gated weights (the same step as SAM's)

Time on this machine is estimated from its own past runs: "about 12 minutes a take on this card".

### Choosing between routes

The picker shows one model on each route that can run it, side by side:

| Wan 2.2, 5s at 720p | Cost | Time |
|---|---|---|
| fal | ~$0.50 | ~2 min |
| RunPod serverless, A100 | ~$0.14 | ~3 min, plus a cold start |
| This PC, RTX 5070 | nothing | ~12 min |

(Placeholders, except RunPod's: an A100 80 GB flex worker is listed at $0.00076 a second, so three minutes is about 14¢.)

Auto's ranking can prefer the cheapest, the fastest, or this machine first. A batch can also wait: **Tonight** queues it on this machine and keeps the computer awake while it works through them. ComfyUI runs one job at a time, so the queue shows each job's place in line.

### The agent suggests it, and guides the setup

When a project reaches a point where running a model yourself would help, the agent says so, rather than quietly paying more or giving up:

- **Something only an open model does.** Replacing someone with SCAIL-2 when nothing connected can.
- **A big pass that would cost much less.** "16 finals: about $14 on fal, about $4 on RunPod, or nothing tonight on this PC, in about 3 hours."
- **Only when it would work.** The card fits the model (from the fit check), or there's a RunPod key or the person could add one.

It offers this as a `choose` hand-off with each option's cost and time and what setting it up takes (downloads, disk space, roughly how long), and keeps the current route as one of the options. Picking one that needs setting up becomes a `provide` hand-off with a new need, `setup`, naming the card to open (ComfyUI on this PC, RunPod). The studio opens Settings on that card, which walks through it with progress and a log, like SAM's. Downloads, installs and keys are the person's clicks: the agent never installs software or handles keys. When the card says ready, the turn goes back to the agent, which checks `list_models` and carries on from where it was. A suggestion the person turns down isn't made again in that project unless they ask.

## Jobs

Video takes minutes and costs money, so a job can't live in one process's memory.

- One file per job in `projects/<id>/jobs/`: the operation, inputs, model and route, the service's request id, status (queued, running, done, failed, canceled), progress, cost, the target (cut and shot), and the assets it made.
- Whichever engine process is running polls the unfinished jobs, and a lock in the file (process and heartbeat) stops two from doing it at once. The studio's engine picks them up again when it starts.
- The MCP tool starts a job and returns its id at once. A closed agent session or a restarted studio loses only the polling, never the result, because the service keeps it under the request id.
- A job aimed at a shot adds its takes as pending straight away ("2 coming · about a minute"), so the shot shows what's on the way.
- Results go into `project.json` through the same validated, version-checked writes the tools use, so they never clobber an edit made in the meantime.
- Cancel, where the service allows it.
- A job through ComfyUI records its host and ComfyUI's prompt id, or RunPod's job id. A local ComfyUI forgets its queue when it restarts, so a local job it no longer knows is sent again (that costs nothing). RunPod keeps results only for a limited time, so they're fetched as soon as they're done.

## Provenance

New optional fields:

- `op`: the operation (`video`, `extend`, `edit-video`…)
- `from`: `{ asset, in, out }`, the footage it was made from
- `cast`: the cast ids it used
- `params`: enough to run it again (length, aspect, preset, strength)
- `job`: the job id

With these, the Library can show what each asset was made from, and Regenerate can run the same request again, with the same model or another.

## Shots

- `generated` gains `cast`, `start` and `end` (`"prev"`, `"next"` or an asset id), `params`, and the picture fields a clip has (`in`, `reframe`, `effects`, `motion`), so a take trims, reframes and carries effects like footage.
- A generated shot's takes can be stills (its board) as well as clips (rough and final). `fidelity` says which stage it's at, and a clip's start frame is usually the chosen still.
- `clip` gains `extend: { before?, after? }` and `version`.

Both keep their anchors; nothing about time changes.

## The agent

- **`list_models`** shows connected services, available models and reasons a request won’t fit.
- **`plan_generation`** previews exact inputs and cost without uploading media. Use **`ltx_clip`** with `preview: true` for a clip repair or reframe.
- **`generate`**: an operation, inputs, a model or Auto, how many, and an optional target shot. Returns job ids at once.
- **`jobs`**: the status of jobs, with an optional `wait` in seconds, so the agent can wait without owning the job.
- Cast edits go through `edit_project`.
- A **budget** (in Settings). Spending within it goes ahead; a pass that would go over it is asked for in `hand_off`, with its estimate, and `generate` refuses past it and says why. A `choose` option can show what it would cost.
- `provide` gets a `cast` need, for pictures of someone or somewhere that only the person has, and a `setup` need, for a card in Settings only the person can complete (see [The agent suggests it](#the-agent-suggests-it-and-guides-the-setup)).
- A **film recipe** (`.agents/skills/film`) for videos made from nothing, beside montage and story: directions, beats as placeholders, cast and sets from the beats, boards, rough, final, as in [A video from nothing](#a-video-from-nothing). This is the cinematic recipe [DESIGN.md](DESIGN.md) plans for.
- A **remaster recipe** for old footage, as in [An old film, remastered](#an-old-film-remastered): logging the film, cast from it and from photos, a level for each shot, recutting, and a trailer first.
- A **make skill** that every recipe uses: when to make footage and when to use what's there, how to write prompts for image and video models, keeping to one model per project, and making two or three takes a shot, then handing off a `choose` with their key frames.

## Order

1. **The pipeline, on one shot** (done: run for real through fal on 2026-10-29, boards from the agent's `generate` and a Kling clip from Inspect). The catalog and fit check (in schema, with tests), fal as the first route for images and video, jobs on disk, the new provenance fields, the take strip in Inspect, and `list_models`, `generate` and `jobs`. Done when Make 2 on a placeholder with Auto gives two takes through fal, a studio restart in the middle doesn't lose them, and the agent can do the same and hand off a choice.
2. **A video from nothing** (done: the cat video ran end to end on 2026-10-29, from a brief to a rendered 58-second vertical cut, made entirely through the agent's tools (overnight, so the agent also made the picks a person would at each hand-off): 8 cast members and a style, 48 sheets and boards, 19 roughs and 4 finals through fal, a song and effects from ElevenLabs, about $11. What it taught is in the film and make skills and in the Gaps below. Cut-outs and Make mode itself moved to phase 3). Cast & sets from the story, from a description and from photos (the Library's right-click menu with Make a character, Make a set and Add to), with cut-outs, descriptions, sheets and variants in Make; references through a start frame; boards, rough and final; estimates for a whole pass; the `cast` need; and the film recipe. Done when the cat video goes from a brief to a watchable rough cut with the agent driving and the person only answering hand-offs and leaving notes.
3. **The rest of Make mode** (done on 2026-10-29: the Edit · Make switch; the composer, the board of takes with what was made from each nested under it, and the queue; a pass over every shot that needs a take, priced per model first; dragging from the Library onto the timeline; cast from faces and people found in footage (up to three stills, moments apart), in the studio and as `cast_from_subject`; Find in my photos, where the agent sorts the Library into who and what recurs and the person keeps the ones they want (a `cast` hand-off); several pictures picked at once in the Library, made into a cast member together; Describe from a cast member's pictures; renaming cast and variant ids everywhere they're used, jobs being made included; lines said by a character, in its own voice; Continue on a clip, from its last frame (`still_from_clip`); and stills from GPT Image, Muse Image and Nano Banana on their own keys or the person's plans). The board of loose takes, the queue, the full composer, cast from subjects and clips, the agent grouping the Library into a cast, selecting several things at once, speakers on lines, and dragging from the Library onto the timeline.
4. **Changing footage** (begun on 2026-10-29 with what old films need first, with nothing to pay for: DV, AVI, MPEG-2, AVCHD and the like come in, and a file that's interlaced, has pixels that aren't square, or won't play as it is plays from a copy in the project, each field a frame; a long file splits at its cuts into moments, in Inspect and as `split_at_cuts`; and what's said is transcribed word by word, on the computer with Whisper through whisper.cpp or by a service (Scribe, which also tells speakers apart, or OpenAI's Whisper), whichever suits the machine, as `transcribe` and `transcript`. Then on 2026-10-30, run on two of the person's own camcorder films (6:49 and 15:50 of 240p, MPEG-1 and MPEG-4 in AVI): voices cleaned by DeepFilterNet on the processor or ElevenLabs' Voice Isolator, only where people talk; and a stretch restored as a version of its clip (`restore`), denoised, steadied a shot at a time, given frames in between by RIFE and upscaled by Real-ESRGAN on the graphics card or SeedVR2 on fal, which clip shots show in its place with the clip's own sound. Footage brought in before playable copies gets one, and a cast member's own photos go to a model cut out). Extend by dragging, relight, new angle, restyle, remove, replace someone, widen. With it, what old films need: deinterlacing on import, splitting a file at its cuts, transcription, separating voices from noise, restoring (upscale, clean-up, steadying), and effects drawn over cut-outs.
5. **Running models yourself.** ComfyUI on this PC (found or installed), with SCAIL-2 and Wan as the first workflows; bring-your-own workflows; Tonight; and the agent's suggestion with the `setup` hand-off. Then RunPod: serverless endpoints, and pods started and stopped for a batch. The remaster recipe comes with this phase, since its remade shots lean on motion transfer and long runs overnight.
6. **More services.** Runway and Gemini directly (Nano Banana runs on a Gemini key since 2026-10-29), and lip-sync.

**Plans as well as keys.** [The plan adapter](../packages/engine/src/plans.ts) can ask Codex or Antigravity for stills and Muse Code 1.5.0+ for [stills and video](https://github.com/meta-models/meta-model-cookbook/tree/main/09_muse_image_video/05_muse_code_image_tool). Settings → Making lists availability separately for each media type. For either [Muse 2.0 model](MODELS.md#december-16-2026--muse-image-20-and-muse-video-20), select the Muse Code plan (`via: "muse-code"`) or a key from Meta (`via: "meta"`), fal (`via: "fal"`) or OpenRouter (`via: "openrouter"`). With no provider preference, Auto picks the available plan over the key for the same model. A quoted plan request stays on the plan. If access expires, check your sign-in and allowance before retrying. The CLI receives local copies of just the selected inputs. Subscription credentials stay inside Muse Code.

If the installed CLI has its experimental video tool switched off, **Settings → Making** offers a checkbox to enable it for Beatsheet. A managed account still needs video access. For each request, Beatsheet checks the browser sign-in and subscription, then runs `muse exec` in a temporary folder with Contributor mode off. A hook checks the generation tool, exact prompt, requested duration and reference order before allowing one call. Check your Muse Code usage before retrying an interrupted generation.

## Gaps

What's built but thin, or set aside for later, as it turns up. Each comes off the list when it's done.

- **Remaining allowance.** A plan request shows zero additional API cost. Muse Code shares its allowance across coding and media. Check `muse usage` for the current window.
- **Image dimensions.** The CLI gets composition guidance in words. Use Meta or fal when a still must have specific pixel dimensions.
- **A still that's mid-request when the engine stops** can be lost on synchronous routes including OpenRouter images, Meta images and the plans. The engine counts it as spent in case it was charged. Jobs already queued on fal can resume by ID. Trying again makes it again.
- **Cut-outs for cast pictures** need SAM on this computer (Settings → People and cut-outs); without it a cast member's photos go to the model whole, sofa and all. Only a character's or prop's own photos are cut out, not its sheet or a still from a clip. A blurry photo cuts out ragged.
- **Dragging a take onto the timeline** needs both on screen; in Make the timeline isn't. Dropping it on a shot's card on the Shots page, Use in (on a take) or the Library does it.
- **Make's page isn't in the link**: `#project/cut/make` opens Make on Shots (or on Made, for a cut with nothing to make), not on the page or the shot that was open.
- **A clip from cast pictures with no board** isn't chained for you (make a still with them, then animate it). The film recipe always boards first.
- **Kling 3's own character references** (its `elements`) aren't used; the board carries the cast instead.
- **The models added on 2026-11-02** (Wan 3.0, Seedance 2.5, Kling 4.0, Gemini Omni Flash, Kling Motion Control, Nano Banana 2.1, GPT Image on fal) send what fal's published schemas ask for, checked field by field, but haven't made a take for real yet.
- **A final isn't its rough made larger** yet: Seedance 2.5's 480p draft can be finished at 1080p by its `draft_id`, and Wan 3.0's final could reuse the rough's seed, but each final is made afresh.
- **Lip sync** is for generated shots: the board made to talk, or the take showing given new mouths. A clip shot of footage can't be dubbed yet (it would be a `version` of the clip, as a restore is), and one take says one person's lines: two people talking in one shot isn't split between their faces (sync-3 can pick a face by a point; it isn't asked to). None of the lip sync models (H3 Max Lip Sync, sync-3, Lipsync 2 Pro, Kling Lip Sync, LatentSync, Kling Avatar 2 Pro, OmniHuman 2, LongCat Avatar, VEED Fabric 1.0, InfiniteTalk on fal and on your own card) has made a take for real yet; the fal ones send what fal's published schemas ask for, and the 4090's ComfyUI found nothing wrong with InfiniteTalk's workflow but its model files, which aren't fetched yet. LTX-2.5 and Wan-Animate-2 on your own card aren't wired.
- **Real people** are every character made from the person's own photos or clips, unless what it was made from says otherwise (picked out as a thing, or a photo looked through for faces with none found). So a pet from a photo nobody looked through counts as a person, and isn't offered Seedance or Gemini Omni Flash.
- **A pass in the studio** runs each model on its winning route (the preferred service if set, else free/cheapest); a single-shot pick can override the route with `via` (or a route chip in the model picker).
- **Find in my photos** hasn't been run with a real agent on a real library: the hand-off, the card and keeping are tested, the agent's grouping isn't.
- **A rename the person undoes** leaves jobs still being made pointing at the new id; the take comes into the Library but not onto the member.
- **Splitting at cuts** finds hard cuts; dissolves and fades need a lower threshold (`split_at_cuts`'s `threshold`) and may still be missed.
- **Knowing voices across clips** compares a person's voice sample (up to 12 seconds of their lines) with each clip in one run of the speaker labeller; it was checked on two clean, synthetic voices across two clips. Two people who sound alike end up in one group, and then neither is named (rather than the wrong one). It needs who's speaking installed here: on a machine with only Scribe, each clip's speakers are named by hand.
- **Faces and voices are joined by who's on screen while each voice talks**, not by watching lips: a voice and a face are paired only when each is clearly the other's (most of the voice's words with that face on screen, and that face on screen mostly for that voice). Two people on screen together taking turns, or a close-up of someone listening, pair nobody, and that's left to naming by hand. Someone the tracker split in two (they left the frame and came back) pairs with both pieces, since those are never on screen at once. Faces aren't recognised across clips (a face is known again only through its voice).
- **Who's speaking here** (sherpa-onnx beside Whisper) was tuned and checked on two clear voices; how it does on a hissy tape with a room full of relatives isn't known yet, and telling it how many people there are (`transcribe`'s `people`) helps. Its Mac and Linux builds are pinned but haven't run.
- **Whisper on a Mac** goes through Homebrew's whisper-cpp, written to it but never run; a Mac without Homebrew is told to get it. Linux gets the processor build only (whisper.cpp publishes no Linux GPU build).
- **A CUDA build that won't run** on a card (a newer one than CUDA 12.4 knows) falls back to the processor build; that fallback is written and unit-tested, not seen on a real card.
- **OpenAI's Whisper** gives words without punctuation (its word list has none), so its lines read flatter than Whisper here or Scribe.
- **Meta's Muse Voice Transcribe and Muse Code's own transcribe** aren't offered: Meta's file API isn't documented where it could be checked, and both give a time for each turn at most, not each word, which shots can't start on.
- **Cleaning removes music too (solved with Demucs).** DeepFilterNet and the Voice Isolator alone keep only voices, so by default a clip is cleaned only where its transcript says people talk. With **Demucs (`htdemucs`)** installed in Settings → Restoring, `clean_sound` (`keepMusic: true`) separates vocals from music & ambience first, cleans ONLY the vocal stem, and remixes the original music & ambience back untouched. `separate_stems` also exposes 2-stem (`vocals`/`no_vocals`) and 4-stem (`vocals`/`drums`/`bass`/`other`) separation directly, and `shift_audio` pairs it with **Rubber Band** (`rubberband --fine --formant`, with ffmpeg fallback) to pitch-shift or pitch-preserving time-stretch voices without touching background music.
- **Changing footage in place (`relight_clip`, `swap_character`, `transfer_performance`):** Light Sphere Relight renders 24 built-in 3D calibration spheres locally (or extracts a custom sphere from any reference still via `extract_light_sphere`) and relights clips into `version: { of, from }` assets via Seedance 2.5; Character Swap (`swap_character`) runs Apache-2.0 MediaPipe Face Landmarker + OpenCV (+ SAM 3 / tracked silhouette matte and depth map in `advanced` mode) to replace a person in footage with any `@cast` character without a 24 GB local GPU (auto-routing real people to Tein and optionally pitch-shifting vocals via Rubber Band + Demucs); and Facial Performance Transfer (`track_performance` + `transfer_performance`) extracts 52 ARKit blendshapes + 3D head pose via MediaPipe and renders a procedural commercial-safe `kit:ClayHead` neutral 3D clay mask to drive any character or board.
- **The Voice Isolator** makes voices anew rather than filtering them: its voices come back a few milliseconds off, and not by the same amount all through. They're lined up where people talk and used alone (never mixed under the original, which sounds hollow), so it has no Light.
- **A steadied version** is moved and zoomed a little to hide the edges, so a subject's boxes (found on the clip) sit slightly off on it: a blur or a name tag that follows someone can drift by a few percent.
- **Restoring blocks the agent's tool** until it's done (minutes for a minute of footage on a fast card; far longer on a slow one, which is why Auto sends that to fal). The studio runs it as a job.
- **What's been run for real** (2026-10-30, on an RTX 4090): DeepFilterNet on both films (about 14 times faster than they play, on the processor); the Voice Isolator on 45 seconds (9¢, under 3 seconds); Real-ESRGAN at 4× on a minute of the fight film (28 shots, 4 min 40 s); SeedVR2 at 2× on 5 seconds (4.6¢, under a minute), which looks more natural than Real-ESRGAN, whose photo model can look painterly on faces; and RIFE from 24 to 48 fps. fal's content checker turned away a stretch of Galileo with fake blood in it, so a film like that is upscaled here. The Mac and Linux builds of the three programs are pinned and unit-tested, not run.
- **4:3 footage in a 16:9 cut** is cropped to fill it (cover), top and bottom; widening it (the frame filled in at the sides) is still to come.
- **Older processes drop new fields.** An engine started before an update (an agent's MCP server, a studio left running) doesn't know fields like `cast`, and leaves them out when it writes the project. Restart them after updating.

## Open questions

- Should a project pin the model it made its first take with, by default?
- Are prices curated in the catalog, or read from each service where it publishes them? Either way the estimate is "about".
- How much handle is worth paying for.
- A budget per turn, per project, or both?
- Does a video made from nothing time its shots by their own lengths (the `shots` spine) until there's music, then move to `music`?
- beatsheet's own ComfyUI, the person's, or both? (Both, I think: look for theirs first.)
- Does beatsheet set up a RunPod endpoint for the person through RunPod's API, or guide them through RunPod's own console first?
- Names: Make or Generate; Cast & sets; the film recipe.

## Sources

- [LTX: Elements and the storyboard update](https://ltx.io/blog/ltx-storyboard-generator-update)
- [TV Tech: Generative Extend launches in Premiere Pro](https://www.tvtechnology.com/news/nab-show-adobe-launches-generative-extend-ai-for-premiere-pro)
- [PetaPixel: Runway Aleph](https://petapixel.com/2025/07/29/runways-new-model-can-transform-existing-video-footage-using-just-a-prompt)
- [ComfyUI: SCAIL-2](https://docs.comfy.org/tutorials/video/zai/scail2)
- [ComfyUI: server routes](https://docs.comfy.org/development/comfyui-server/comms_routes)
- [RunPod: ComfyUI on Serverless](https://docs.runpod.io/tutorials/serverless/comfyui)
- [RunPod: Serverless pricing](https://docs.runpod.io/serverless/pricing)
