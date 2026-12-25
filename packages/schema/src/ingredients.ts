/**
 * The pieces a designed video is put together from, each with a note on what it's for, and the vibes that say which of
 * them belong together. An agent picks the vibe first and takes only pieces that fit it: a good transition in the wrong
 * film is a bad transition. Searched the way the sound library is.
 */
import { everyWordThenAny, scoreSfxMatch, sfxQueryTokens } from "./sfx.ts";

export const INGREDIENT_KINDS = ["transition", "type", "typeface", "device", "move", "background"] as const;
export type IngredientKind = (typeof INGREDIENT_KINDS)[number];

export type Ingredient = {
  id: string;
  kind: IngredientKind;
  name: string;
  /** What it looks like. */
  description: string;
  /** What it says to someone watching: the reason to pick it over the others. */
  says: string;
  useFor: string[];
  avoidFor: string[];
  tags: string[];
  character?: string;
  /** The JSON or call that uses it. */
  use: string;
  /** Sounds that go with it: built-in ids, with how to line them up. */
  sounds?: { sound: string; how: string }[];
};

export type Vibe = {
  id: string;
  name: string;
  /** What a viewer feels, in a line. */
  feel: string;
  useFor: string[];
  avoidFor: string[];
  tags: string[];
  /** Ingredient ids that tend to suit it. */
  pieces: string[];
  pace: string[];
  light: string[];
  words: string[];
  sound: string[];
  /** What would break any film of this kind, whatever its style. */
  leaveOut: string[];
  /** What to decide, and what holds however it's decided. One film's order of shots belongs in its case. */
  shape: string[];
  /** The full guide, beside the motion recipe. */
  guide: string;
};

export const INGREDIENTS: readonly Ingredient[] = [
  // Transitions that move both shots.
  {
    id: "push", kind: "transition", name: "Push",
    description: "The next shot slides in with a soft leading edge while the one before gives way more slowly behind it, both smeared by their speed. On a shared stage background it reads as one room the camera turns through.",
    says: "And next. The same thought, one step on.",
    useFor: ["next feature", "next step in a list", "headline to the product it names", "moving along"],
    avoidFor: ["going deeper into the same thing", "a change of subject", "footage of people"],
    tags: ["slide", "both shots", "camera", "smooth", "swipe", "continuous"], character: "calm, confident",
    use: '"transition": { "kind": "push", "direction": "left" }',
  },
  {
    id: "through", kind: "transition", name: "Fly through",
    description: "The camera flies into a point of the outgoing shot, which rushes past in blur, and the next shot opens out of that point.",
    says: "Look inside. This leads somewhere bigger.",
    useFor: ["result or payoff", "from the tool to what it made", "a change of place", "the one big turn"],
    avoidFor: ["every cut", "two shots of the same screen", "small type that has to stay readable"],
    tags: ["zoom", "fly", "both shots", "depth", "reveal", "camera"], character: "bold",
    use: '"transition": { "kind": "through", "focus": { "x": 0.5, "y": 0.45 } }',
  },
  {
    id: "expand", kind: "transition", name: "Expand from the screen",
    description: "The next shot grows out of a box in this one, the display of a device or a card, until it fills the frame, and the device slides out past the edges with it.",
    says: "Now we're in it. From about the product to using it.",
    useFor: ["device screen to full screen", "card to detail", "into the product", "match cut"],
    avoidFor: ["shots with nothing to grow from", "a turned device: bring it to front first", "going to a part of the display: move the device's camera there instead"],
    tags: ["morph", "match", "both shots", "screen", "device", "zoom in", "shape"], character: "precise",
    use: '"transition": { "kind": "expand", "from": "screen" }  (after a kit:Device whose last move is to "front", into the same recording full frame; or "from": {x,y,w,h,radius} out of a scene of your own)',
  },
  {
    id: "dissolve", kind: "transition", name: "Dissolve",
    description: "The next shot fades up over the one before while it plays on, and their sounds cross.",
    says: "Time passes, or these two belong together.",
    useFor: ["time passing", "footage to footage", "a soft change of mood", "memories"],
    avoidFor: ["designed scenes: it reads as a slide deck", "covering for a missing idea"],
    tags: ["crossfade", "both shots", "soft", "film"], character: "gentle",
    use: '"transition": { "kind": "dissolve", "duration": 0.6 }',
  },
  // Entrances: only the shot coming in moves, over whatever is on the tracks below it.
  { id: "pop", kind: "transition", name: "Pop", description: "Springs up from small with a little overshoot.", says: "Ta-da.", useFor: ["cut-outs", "stickers", "pieces landing on a beat"], avoidFor: ["full-frame shots", "sleek brands"], tags: ["entrance", "bounce", "playful", "spring"], character: "playful", use: '"transition": { "kind": "pop" }', sounds: [{ sound: "pop", how: 'at the shot\'s start, align "sync"' }] },
  { id: "fade", kind: "transition", name: "Fade in", description: "Fades up from what's beneath: black on the bottom track.", says: "We begin.", useFor: ["the first shot", "an overlay appearing"], avoidFor: ["between two shots on one track: it dips to black, so use dissolve"], tags: ["entrance", "soft"], character: "neutral", use: '"transition": { "kind": "fade" }' },
  { id: "slide-up", kind: "transition", name: "Slide up", description: "Rises into place as it fades in.", says: "Here's this too.", useFor: ["overlays", "labels", "cut-outs"], avoidFor: ["full-frame shots with nothing beneath"], tags: ["entrance", "overlay"], character: "neutral", use: '"transition": { "kind": "slide-up" }' },
  { id: "zoom", kind: "transition", name: "Zoom in", description: "Settles down from slightly large.", says: "Look at this.", useFor: ["photos on a beat", "montage"], avoidFor: ["interface shots"], tags: ["entrance", "beat", "punch"], character: "energetic", use: '"transition": { "kind": "zoom" }' },
  { id: "whip", kind: "transition", name: "Whip", description: "Slams in sideways with motion blur, like a camera whipped round.", says: "Quick! Over here.", useFor: ["travel", "sport", "fast social edits"], avoidFor: ["calm brands", "anything to read"], tags: ["entrance", "fast", "camera", "blur"], character: "restless", use: '"transition": { "kind": "whip" }' },
  { id: "flash", kind: "transition", name: "Flash", description: "A burst of white that clears.", says: "A photo was taken.", useFor: ["photos", "the drop"], avoidFor: ["product demos", "more than once or twice"], tags: ["entrance", "beat", "camera", "white"], character: "loud", use: '"transition": { "kind": "flash" }' },
  { id: "wipe", kind: "transition", name: "Wipe", description: "Uncovered from one side by a hard edge.", says: "Before, and after.", useFor: ["before and after", "comparisons"], avoidFor: ["general use"], tags: ["entrance", "edge", "compare"], character: "graphic", use: '"transition": { "kind": "wipe" }' },
  { id: "glitch", kind: "transition", name: "Glitch", description: "Tears into colour-split slices for a moment.", says: "Something is broken, or this is the internet.", useFor: ["games", "horror", "a joke about a bug"], avoidFor: ["sleek brands", "families", "anything calm"], tags: ["entrance", "digital", "distortion"], character: "aggressive", use: '"transition": { "kind": "glitch" }' },
  { id: "blur", kind: "transition", name: "Blur in", description: "Comes into focus from a heavy blur.", says: "It comes to you.", useFor: ["dreams", "overlays", "first shot"], avoidFor: ["cut after cut"], tags: ["entrance", "focus", "soft"], character: "soft", use: '"transition": { "kind": "blur" }' },
  { id: "slam", kind: "transition", name: "Slam", description: "Drops in huge and lands with a shake.", says: "BOOM.", useFor: ["comedy", "sport", "a loud hook"], avoidFor: ["sleek brands", "more than once"], tags: ["entrance", "impact", "shake", "loud"], character: "loud", use: '"transition": { "kind": "slam" }' },

  // Type that moves.
  {
    id: "type-focus", kind: "type", name: "Into focus",
    description: "Words come into focus one after another as they rise a little, then drift almost imperceptibly. With narration, each lands as it's spoken.",
    says: "A considered thought, said once.",
    useFor: ["headline", "claim", "opening line", "spoken lines"], avoidFor: ["long sentences", "jokes", "labels on a picture"],
    tags: ["kinetic", "blur", "stagger", "headline", "sleek", "words"], character: "calm, modern",
    use: '{ "kind": "coded", "component": "kit:Type", "props": { "text": "Your agent edits.\\nYou direct.", "motion": "focus", "accent": "direct", "bg": "stage" } }',
  },
  {
    id: "type-mask", kind: "type", name: "Up from the baseline",
    description: "Whole lines slide up from behind their own baseline, a beat apart, and stop.",
    says: "A title. Set, not spoken.",
    useFor: ["feature name", "chapter", "end card", "a line beside a device"], avoidFor: ["words that have to land on speech"],
    tags: ["title", "reveal", "lines", "editorial", "end card", "clip"], character: "crisp",
    use: '{ "kind": "coded", "component": "kit:Type", "props": { "text": "Notes land\\non the frame", "motion": "mask", "kicker": "Review", "side": "left", "bg": "stage" } }',
  },
  { id: "type-words", kind: "type", name: "Word by word", description: "Big words slammed in one at a time as they're spoken.", says: "Listen!", useFor: ["loud hooks", "social", "comedy"], avoidFor: ["sleek brands", "interface shots"], tags: ["kinetic", "slam", "words", "loud", "social"], character: "loud", use: '{ "kind": "coded", "component": "kit:Words", "props": { "text": "…" } }' },
  {
    id: "type-label", kind: "type", name: "Label",
    description: "A few heavy words on a solid block of the product's colour. It sits in one place for the whole film and its words swap on a cut.",
    says: "This is what you're looking at.",
    useFor: ["words over fast-changing pictures", "names and facts", "social", "watching without sound"], avoidFor: ["sleek brands", "long sentences", "moving it about"],
    tags: ["label", "caption", "block", "tape", "social", "short", "readable"], character: "blunt, friendly",
    use: "a small scene of your own on a text track above the pictures, one shot per label, each starting on the same beat as its picture; no transition",
  },
  {
    id: "type-in-world", kind: "type", name: "Words in the world",
    description: "One to three words, or a number, as solid letters standing in the scene beside what they name, with its light and its shadows.",
    says: "This, here, is forty degrees.",
    useFor: ["measurements", "naming a part", "the answer at the end of an explainer", "credits and a title made of the film's own world", "3D scenes"], avoidFor: ["headlines", "sentences", "repeating the narration", "footage with no model in it"],
    tags: ["3d", "label", "number", "measure", "explainer", "diagram", "sign", "letters", "credits", "title"], character: "plain, physical",
    use: "extruded letters in the scene's own 3D world (write_scene), placed beside the thing they measure and arriving on the word that says it",
  },

  // Typefaces.
  { id: "face-geist", kind: "typeface", name: "Geist", description: "A Swiss-style sans drawn for screens: even, precise, close-set.", says: "Built by people who care about detail.", useFor: ["developer tools", "AI", "infrastructure"], avoidFor: ["food", "family", "crafts"], tags: ["sans", "tech", "swiss", "neutral"], character: "precise", use: 'add_font "Geist" [400, 600]; fonts { "display": "Geist", "displayWeight": 600, "body": "Geist", "caps": false }' },
  { id: "face-instrument", kind: "typeface", name: "Instrument Sans with Instrument Serif", description: "A slightly condensed sans, with a high-contrast serif for a word or a headline that should feel written.", says: "Thoughtful, with a point of view.", useFor: ["writing tools", "design tools", "finance", "launches with a story"], avoidFor: ["dense interface copy in the serif"], tags: ["sans", "serif", "editorial", "elegant"], character: "editorial", use: 'add_font "Instrument Serif" [400] and "Instrument Sans" [400, 600]; fonts { "display": "Instrument Serif", "displayWeight": 400, "body": "Instrument Sans", "caps": false }' },
  { id: "face-hanken", kind: "typeface", name: "Hanken Grotesk", description: "An open, friendly grotesque that stays serious at large sizes.", says: "Clear and easy to like.", useFor: ["productivity", "health", "education", "teams"], avoidFor: ["luxury"], tags: ["sans", "friendly", "clean"], character: "warm, clear", use: 'add_font "Hanken Grotesk" [400, 600]; fonts { "display": "Hanken Grotesk", "displayWeight": 600, "body": "Hanken Grotesk", "caps": false }' },
  { id: "face-figtree", kind: "typeface", name: "Figtree", description: "A geometric sans with soft, simple shapes.", says: "Simple. Anyone can use this.", useFor: ["consumer apps", "marketplaces", "payments"], avoidFor: ["developer tools that want an edge"], tags: ["sans", "geometric", "friendly", "consumer"], character: "light, simple", use: 'add_font "Figtree" [400, 600]; fonts { "display": "Figtree", "displayWeight": 600, "body": "Figtree", "caps": false }' },

  // Devices, live in 3D.
  { id: "device-laptop", kind: "device", name: "Laptop", description: "A real 3D laptop on the stage with the project's screenshot or recording on its display, sharp at any distance.", says: "This is a real tool on a real desk.", useFor: ["desktop software", "dashboards", "editors", "establishing the product"], avoidFor: ["mobile apps", "holding for a whole feature: go into the screen"], tags: ["3d", "mockup", "desktop", "screen", "product"], character: "premium", use: '{ "kind": "coded", "component": "kit:Device", "props": { "kind": "laptop", "asset": "<recording>", "view": "hero", "moves": [{ "at": 1.8, "to": "front" }] } }' },
  { id: "device-phone", kind: "device", name: "Phone", description: "A 3D phone with a vertical screenshot, recording or video on it.", says: "It's in your pocket.", useFor: ["mobile apps", "vertical video", "the finished result"], avoidFor: ["landscape recordings"], tags: ["3d", "mockup", "mobile", "screen", "product"], character: "premium", use: '{ "kind": "coded", "component": "kit:Device", "props": { "kind": "phone", "asset": "<vertical recording>", "view": "hero-right" } }' },
  { id: "device-window", kind: "device", name: "Floating window", description: "The interface alone as a thin pane with a soft shadow, no hardware.", says: "Just the product.", useFor: ["interface close-ups", "following a laptop shot", "web apps"], avoidFor: ["the first time we see the product, when a device gives scale"], tags: ["ui", "screen", "pane", "browser", "product"], character: "minimal", use: '{ "kind": "coded", "component": "kit:Device", "props": { "kind": "window", "asset": "<recording>", "view": "front", "enter": "none" } }' },

  // Moves.
  { id: "move-focus", kind: "move", name: "Push in on a control", description: "The camera travels to one part of the display until it fills the frame, then holds still while something happens there.", says: "Watch this bit.", useFor: ["the button that matters", "typing", "a result appearing", "small text"], avoidFor: ["moving while there's something to read"], tags: ["camera", "zoom", "ui", "detail", "close-up"], character: "deliberate", use: '"moves": [{ "at": 1.2, "to": { "x": 0.30, "y": 0.42, "w": 0.36, "h": 0.36 }, "dur": 1.2 }]  (a box on the display, 0..1; read it off a frame of the recording)' },
  { id: "move-square", kind: "move", name: "Turn to face", description: "A turned device comes round square to the camera and stops.", says: "Ready.", useFor: ["before an expand", "before anything has to be read"], avoidFor: ["the end of a video"], tags: ["camera", "rotate", "device", "setup"], character: "deliberate", use: '"moves": [{ "at": 1.8, "to": "front" }]' },
  { id: "move-cursor", kind: "move", name: "Pointer", description: "A large drawn pointer glides to a control in one arc and presses it, with a ring.", says: "You do this.", useFor: ["showing the one action", "recordings made without a cursor"], avoidFor: ["recordings that show their own cursor", "more than three stops"], tags: ["cursor", "click", "ui", "demo"], character: "clear", use: '"cursor": [{ "at": 0.4, "x": 0.8, "y": 0.4 }, { "at": 1.6, "x": 0.55, "y": 0.6, "click": true }]', sounds: [{ sound: "click-mouse-medium", how: 'on the click\'s time, align "sync", gain 0.4' }] },
  {
    id: "move-anchor", kind: "move", name: "Match cut on one point",
    description: "One point (a wheel's hub, a face, the tip of a knife) sits at the same place on screen in shot after shot while everything around it changes, by a hard cut or by going into the point and out of it in the next picture.",
    says: "Same thing, and look what happened to it.",
    useFor: ["the trick of a social short", "one subject in many versions", "before and after", "time-lapses", "very fast cutting"], avoidFor: ["pictures with nothing in common", "interfaces with something to read"],
    tags: ["match cut", "match", "anchor", "aligned", "zoom", "beat", "montage", "social", "loop"], character: "satisfying",
    use: "measure the point in every picture, then place each picture so it lands there: a clip or photo shot's reframe, or a scene of your own when the camera travels through it",
  },
  {
    id: "move-one-shot", kind: "move", name: "One camera, no cuts",
    description: "The whole explanation is one place with one object in it. The camera travels between thoughts, closer to measure, round the side to see depth, back to see it all, and is still while there's something to read.",
    says: "Come round here, you'll see it.",
    useFor: ["how something works", "science and maths", "one object seen several ways", "narrated explainers"], avoidFor: ["lists of unrelated points", "fast social cuts", "real screens with a lot to read"],
    tags: ["camera", "3d", "continuous", "oner", "explainer", "explain", "diagram", "orbit"], character: "curious, unhurried",
    use: "one write_scene component with the object and the camera's stops keyed to spoken words, used by every shot in a row with the same props; useScene().start says where in the film each shot is",
  },
  {
    id: "move-real-ground", kind: "move", name: "Model on real ground",
    description: "A 3D object stands in filmed or generated footage, lit from the same side, with its shadow on the ground. Then the footage goes out of focus and brightens to a plain floor while the object stays exactly where it was.",
    says: "This real thing. Let's take a look at it.",
    useFor: ["going from the question to the explanation", "coming back at the end", "hiding a cut between a clip and a model"], avoidFor: ["scenery built from simple shapes", "clips whose ground can't be measured"],
    tags: ["3d", "footage", "composite", "shadow", "match", "handover", "explainer", "blockout", "generated"], character: "seamless",
    use: "a write_scene component with the clip under a transparent 3D canvas: a floor that only takes shadows, a key light placed as in the clip, and anything on the ground moved by the clip's own measured scroll",
  },

  // Backgrounds.
  { id: "stage-dark", kind: "background", name: "Dark stage", description: "Near-black with one soft light from above and a trace of the accent on the floor.", says: "Attention, please. Expensive.", useFor: ["dark interfaces", "developer tools", "cinematic launches"], avoidFor: ["light interfaces, which glare on it"], tags: ["dark", "studio", "light", "gradient"], character: "dramatic", use: '"bg": "stage-dark"' },
  { id: "stage-light", kind: "background", name: "Light stage", description: "Soft white falling to grey, with a breath of the accent.", says: "Clear, open, easy.", useFor: ["light interfaces", "consumer and team products", "health", "education"], avoidFor: ["low-contrast accents as text"], tags: ["light", "studio", "white", "gradient"], character: "airy", use: '"bg": "stage-light"' },
  { id: "stage-accent", kind: "background", name: "Accent stage", description: "The brand's colour, lit from above.", says: "This is us.", useFor: ["one moment: the payoff or the end card"], avoidFor: ["behind interfaces", "more than once"], tags: ["colour", "brand", "bold"], character: "bold", use: '"bg": "stage-accent"' },
];

export const VIBES: readonly Vibe[] = [
  {
    id: "product-demo",
    name: "Polished product demo",
    feel: "Somebody who'd never heard of it understands what it does, and it felt good to watch.",
    useFor: ["software launches", "SaaS and app demos", "feature announcements", "website hero videos", "developer tools"],
    avoidFor: ["family footage", "comedy", "event recaps", "anything whose charm is being rough"],
    tags: ["product", "demo", "saas", "software", "app", "launch", "sleek", "polished", "premium", "ui", "screen recording", "feature", "website"],
    pieces: ["type-focus", "type-mask", "face-geist", "face-instrument", "face-hanken", "face-figtree", "device-laptop", "device-phone", "device-window", "move-focus", "move-square", "move-cursor", "push", "expand", "through", "stage-dark", "stage-light", "stage-accent"],
    pace: ["Reading and a moving camera compete, so give each its time."],
    light: ["From the interface: a light one glares in a dark room, and a dark one in a dark room can leave the frame nearly black."],
    words: ["None, a few per shot or a narrator, by how much the picture says and whether it's watched with sound.", "Every claim is seen, not only said."],
    sound: ["From the product and its audience. Try more than one track and let the person hear them.", "The built-in whooshes, keyboard and mouse sounds are real recordings; other built-in objects are made by code and can sound it."],
    leaveOut: ["a drawn, fake interface", "claims with no shot behind them", "shots that could swap places without anyone noticing", "an interface too small to read where it's watched"],
    shape: [
      "Open by design: the guide lists the choices (what holds it together, where it opens, how the product appears, the room, the pace) and what might decide each. Think of three films that differ in what holds them together before choosing.",
      "Whatever the form, show the real product, make one thing clear, and leave the name up long enough to read.",
    ],
    guide: ".agents/skills/motion/vibes/product-demo.md",
  },
  {
    id: "social-short",
    name: "Social short",
    feel: "Somebody scrolling stops, gets it, and wants to send it to a friend.",
    useFor: ["Reels, TikTok and Shorts", "something you made", "small brands and makers", "build and craft videos", "before and after", "teasers"],
    avoidFor: ["website hero videos", "software that needs reading", "family films and weddings", "anything solemn"],
    tags: ["social", "short", "reel", "tiktok", "shorts", "vertical", "hook", "loop", "trick", "match cut", "maker", "craft", "beat", "fast", "playful", "viral"],
    pieces: ["move-anchor", "move-one-shot", "type-label", "type-words", "through", "expand", "push", "wipe"],
    pace: ["Faster and faster, steady on the beat, or one long take: whether people need to compare, follow or wait."],
    light: ["The pictures' own. Phone footage is often HDR and looks grey if it's pulled out without converting."],
    words: ["It has to make sense muted.", "At 1080 x 1920, anything to be read sits 270 to 1250 from the top, at least 65 from the left and 130 from the right."],
    sound: ["From who's watching and what it's about: playful, sleek and funny are different films. Start with a song the person already uses for the subject, if there is one.", "Find the notes the song really plays, and where its low end arrives, before placing cuts on it."],
    leaveOut: ["a first frame nobody would stop for", "a second subject", "words the apps cover up"],
    shape: [
      "Open by design: the guide lists the choices (what carries it, the first second, rhythm, words, music, the end) and what might decide each. Think of three films that differ in what carries them before choosing.",
      "Whatever the form, show the real thing at some point, and have one moment worth sending to somebody.",
    ],
    guide: ".agents/skills/motion/vibes/social-short.md",
  },
  {
    id: "explainer",
    name: "Explainer",
    feel: "At the end, somebody can say why.",
    useFor: ["how something works", "science, maths and engineering", "teaching one idea", "why something looks or behaves oddly", "narrated films"],
    avoidFor: ["feature tours", "lists of benefits", "event recaps"],
    tags: ["explainer", "explain", "how it works", "science", "education", "teaching", "concept", "diagram", "narrated", "voiceover", "curious"],
    pieces: ["move-one-shot", "move-real-ground", "move-focus", "move-anchor", "type-in-world", "type-mask", "type-focus", "type-label", "face-geist", "face-instrument", "face-hanken", "face-figtree", "device-laptop", "device-phone", "device-window", "push", "expand", "through", "wipe", "stage-light", "stage-dark"],
    pace: ["One claim at a time, and room to look: reading, listening and following a movement compete."],
    light: ["From the subject and where the viewer meets it: a real place, a studio, a page, a screen. A change between them needs a reason."],
    words: ["Labels, lines, captions or none, by where it's watched and how busy the picture is.", "Every fact has a source and every sum has been checked."],
    sound: ["From the subject and who it's for: curious, calm, urgent, or only a voice."],
    leaveOut: ["pictures that only decorate the voice", "a second question", "parts that could swap places"],
    shape: [
      "Open by design: the guide lists the choices (what carries it, where it starts, how it holds together, when the term comes) and what might decide each. Think of three films that differ in what carries them before choosing.",
      "Whatever the form, each part uses the one before, and the picture explains with the sound off.",
    ],
    guide: ".agents/skills/motion/vibes/explainer.md",
  },
  {
    id: "title-sequence",
    name: "Title sequence",
    feel: "The names go by, and by the end you know what kind of film this is and want to see it.",
    useFor: ["opening titles for a film, series or episode", "credits", "a title that needs more than a card", "a mood piece with a few words in it"],
    avoidFor: ["explaining a product", "a feed, where the first second has to stop somebody", "anything with a call to action"],
    tags: ["title", "titles", "sequence", "opening", "credits", "film", "cinematic", "atmosphere", "mood", "slow", "dark", "thriller", "trailer", "main title"],
    pieces: ["type-in-world", "type-mask", "type-focus", "move-one-shot", "face-instrument", "dissolve", "fade", "blur", "stage-dark"],
    pace: ["The film's own. Every name stays up long enough to read twice."],
    light: ["From the film. Dark ones lose their detail first on a small or bright screen, so check there."],
    words: ["Names spelled as given and in the order given: on a real production, size and order may be agreed in contracts.", "The title gets its own moment."],
    sound: ["The film's music, if there is any: ask before making some.", "With no beat to cut to, find the notes and swells and time the names to those."],
    leaveOut: ["the plot", "names that go before they can be read", "a style that would suit any other title as well"],
    shape: [
      "Open by design: the guide lists the choices (what carries it, how the names live in it, where the title comes, pace, lettering, sound) and what might decide each. Think of three sequences that differ in what carries them before choosing.",
      "Whatever the form, it belongs to this film, and it ends where the film's first shot can begin.",
    ],
    guide: ".agents/skills/motion/vibes/title-sequence.md",
  },
];

/** A film somebody was happy with, written up: evidence of what worked once, not a way everything should be made. */
export type Case = { id: string; name: string; vibe: string; /** What it had to do. */ brief: string; /** What reading it helps with. */ readFor: string[]; tags: string[]; file: string };

export const CASES: readonly Case[] = [
  {
    id: "beatsheet-demo", name: "beatsheet's own demo", vibe: "product-demo",
    brief: "What beatsheet does, for people who make videos and have never heard of it. No narration, 16:9, 20 seconds.",
    readFor: ["a demo that has become a row of nice shots", "joining shots with something from the product", "choosing music for a calm film, after three tracks that didn't fit"],
    tags: ["product", "demo", "software", "screen recording", "timeline", "camera", "one shot", "music", "percussion", "whoosh", "typing", "generic"],
    file: ".agents/skills/motion/cases/beatsheet-demo.md",
  },
  {
    id: "muse-cam-short", name: "Muse Cam, through the lens", vibe: "social-short",
    brief: "A homemade camera that takes every photo in another style, for people scrolling. Muted-friendly, 9:16, 17 seconds, loops.",
    readFor: ["many versions of one thing in a few seconds", "going from pictures of a thing to the thing itself", "fitting an edit to a song with a quiet bar before its drop", "an ending that leads back to the start"],
    tags: ["social", "short", "vertical", "loop", "trick", "match cut", "lens", "zoom", "exploded view", "3d model", "maker", "beat", "drop", "stop motion", "techno"],
    file: ".agents/skills/motion/cases/muse-cam-short.md",
  },
  {
    id: "backwards-wheel", name: "The Backwards Wheel", vibe: "explainer",
    brief: "Why a bicycle's wheels can seem to turn backwards on camera, for curious viewers. Narrated, 16:9, 34.5 seconds.",
    readFor: ["an explanation that has turned into a row of diagrams", "showing something unseen, like time, as a direction in space", "handing over from a generated clip to a 3D model", "footage that has to show a movement exactly"],
    tags: ["explainer", "3d", "narrated", "diagram", "slideshow", "generated clip", "blockout", "composite", "illusion", "camera"],
    file: ".agents/skills/motion/cases/backwards-wheel.md",
  },
  {
    id: "depth-chart", name: "Depth Chart", vibe: "title-sequence",
    brief: "The opening titles of an invented slow thriller about a survey ship. Three credits and a title, no narration, 2.39:1, 24 seconds.",
    readFor: ["words that look laid on top of the picture", "holding attention while slow and dark", "timing to music with no beat", "an ending that gives the rest a second meaning", "atmosphere with no footage", "3D that looks hard, too crisp and computer-made", "a movement that stops too abruptly", "water, ripples and other effects that look drawn on top"],
    tags: ["title", "credits", "opening", "cinematic", "3d", "map", "chart", "contour", "sonar", "sea", "dark", "slow", "thriller", "shader", "camera", "ambient", "cello", "water", "ripple", "settle", "follow-through"],
    file: ".agents/skills/motion/cases/depth-chart.md",
  },
  {
    id: "one-long-sentence", name: "One Long Sentence", vibe: "social-short",
    brief: "A sentence that does what it says, for a showcase. Lettering only, 1:1, 20 seconds, loops.",
    readFor: ["type that has to carry a film by itself", "words that move for no reason", "stretching letters without distorting them", "a steady track that feels laid under the picture", "one shot that gets from one place to a very different one"],
    tags: ["kinetic type", "typography", "lettering", "words", "sentence", "letters", "font", "stretch", "square", "loop", "one shot", "dot", "typing", "techno", "groove", "motion blur"],
    file: ".agents/skills/motion/cases/one-long-sentence.md",
  },
  {
    id: "continue", name: "Continue?", vibe: "product-demo",
    brief: "An arcade cabinet its maker designed for a discontinued smart display, for people who have never heard of either. Blender, no narration, 16:9, 44 seconds.",
    readFor: ["a subject most viewers won't recognise", "a story that starts with something ending", "an assembly that has to be believed, one part at a time", "a page of text the viewer needs one word of", "a screen in a close-up that looks like a screenshot", "a song with no build, for a film that needs one", "a long render that has to be checked"],
    tags: ["product", "maker", "physical", "object", "hardware", "3d print", "cad", "blender", "cycles", "build", "assembly", "countdown", "arcade", "game", "retro", "article", "monitor", "drawer", "dark", "story", "unfamiliar", "discontinued", "piano", "techno"],
    file: ".agents/skills/motion/cases/continue.md",
  },
  {
    id: "one-in-a-hundred", name: "One in a Hundred", vibe: "explainer",
    brief: "Who else is awake at 3 a.m., from a national time use survey, told with an apartment block of a hundred windows. No narration, 9:16, 34 seconds, loops.",
    readFor: ["a percentage nobody would remember", "a chart that feels like a slide", "statistics about people, with no people in them", "a figure that needs a footnote to be true", "a still that looks frozen because the film spends time on it", "a loop that goes through somebody moving", "music for a film whose timing is already fixed"],
    tags: ["data", "data story", "statistics", "survey", "chart", "graph", "numbers", "percent", "percentages", "infographic", "count", "people", "windows", "building", "city", "night", "day", "clock", "time", "blender", "cycles", "one shot", "vertical", "loop", "generated clip", "techno"],
    file: ".agents/skills/motion/cases/one-in-a-hundred.md",
  },
  {
    id: "slow-train", name: "Slow Train", vibe: "title-sequence",
    brief: "A real railway crossed from the sea to the high Andes over a relief map, in one day's light. No narration, 16:9, 35 seconds, one shot.",
    readFor: ["a route or journey that has to be shown on a map", "a number that climbs and means nothing by itself", "a model that looks like basic shapes", "something big that has to follow a winding path", "one long camera move that has to stay interesting", "a sound from the subject that could carry the rhythm", "a proud claim with one source"],
    tags: ["map", "route", "journey", "travel", "trip", "place", "geography", "terrain", "relief", "mountains", "height", "altitude", "landscape", "train", "railway", "vehicle", "path", "day", "night", "sun", "sunset", "3d", "model", "primitives", "detail", "camera", "one shot", "counter", "shader", "techno"],
    file: ".agents/skills/motion/cases/slow-train.md",
  },
];

/** Cases that match, best first. */
export function searchCases(opts: { query?: string; vibe?: string } = {}): Case[] {
  const tokens = sfxQueryTokens(opts.query), raw = opts.query?.trim().toLowerCase() ?? "";
  return everyWordThenAny(tokens, (anyWord) =>
    CASES.map((x, i) => ({ x, i, score: scoreSfxMatch({ id: x.id, name: x.name, category: x.vibe, tags: x.tags, useFor: x.readFor, description: x.brief }, tokens, raw, anyWord) }))
      .filter(({ x, score }) => score > 0 && (!opts.vibe || x.vibe === opts.vibe)),
  ).found.sort((a, b) => b.score - a.score || a.i - b.i).map(({ x }) => x);
}

const byId = new Map(INGREDIENTS.map((x) => [x.id, x]));
export const ingredient = (id: string): Ingredient | undefined => byId.get(id);
export const vibeOf = (id: string): Vibe | undefined => VIBES.find((v) => v.id === id);

/** Pieces that match, best first. With a vibe, only the ones that belong in it. */
export function searchIngredients(opts: { query?: string; kind?: IngredientKind; vibe?: string; limit?: number } = {}): Ingredient[] {
  const tokens = sfxQueryTokens(opts.query), raw = opts.query?.trim().toLowerCase() ?? "";
  const vibe = opts.vibe ? vibeOf(opts.vibe) : undefined;
  return everyWordThenAny(tokens, (anyWord) =>
    INGREDIENTS.map((x, i) => ({ x, i, score: scoreSfxMatch({ ...x, category: x.kind, description: `${x.description} ${x.says}` }, tokens, raw, anyWord) }))
      .filter(({ x, score }) => score > 0 && (!opts.kind || x.kind === opts.kind) && (!vibe || vibe.pieces.includes(x.id))),
  )
    .found.sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, opts.limit ?? 40)
    .map(({ x }) => x);
}
