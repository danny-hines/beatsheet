/**
 * The pieces a designed video is put together from, each with a note on what it's for, and the vibes that say which of
 * them belong together. An agent picks the vibe first and takes only pieces that fit it: a good transition in the wrong
 * film is a bad transition. Searched the way the sound library is.
 */
import { scoreSfxMatch, sfxQueryTokens } from "./sfx.ts";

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
  /** Ingredient ids that belong. */
  pieces: string[];
  pace: string[];
  light: string[];
  words: string[];
  sound: string[];
  /** What would break it. */
  leaveOut: string[];
  /** The order it tells a story in; each line is a shot or two. */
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

  // Backgrounds.
  { id: "stage-dark", kind: "background", name: "Dark stage", description: "Near-black with one soft light from above and a trace of the accent on the floor.", says: "Attention, please. Expensive.", useFor: ["dark interfaces", "developer tools", "cinematic launches"], avoidFor: ["light interfaces, which glare on it"], tags: ["dark", "studio", "light", "gradient"], character: "dramatic", use: '"bg": "stage-dark"' },
  { id: "stage-light", kind: "background", name: "Light stage", description: "Soft white falling to grey, with a breath of the accent.", says: "Clear, open, easy.", useFor: ["light interfaces", "consumer and team products", "health", "education"], avoidFor: ["low-contrast accents as text"], tags: ["light", "studio", "white", "gradient"], character: "airy", use: '"bg": "stage-light"' },
  { id: "stage-accent", kind: "background", name: "Accent stage", description: "The brand's colour, lit from above.", says: "This is us.", useFor: ["one moment: the payoff or the end card"], avoidFor: ["behind interfaces", "more than once"], tags: ["colour", "brand", "bold"], character: "bold", use: '"bg": "stage-accent"' },
];

export const VIBES: readonly Vibe[] = [
  {
    id: "product-demo",
    name: "Polished product demo",
    feel: "Calm confidence. One product in one well-lit room, a camera that knows where it's going, and time to read.",
    useFor: ["software launches", "SaaS and app demos", "feature announcements", "website hero videos", "developer tools"],
    avoidFor: ["family footage", "comedy", "event recaps", "anything whose charm is being rough"],
    tags: ["product", "demo", "saas", "software", "app", "launch", "sleek", "polished", "premium", "ui", "screen recording", "feature", "website"],
    pieces: ["type-focus", "type-mask", "face-geist", "face-instrument", "face-hanken", "face-figtree", "device-laptop", "device-phone", "device-window", "move-focus", "move-square", "move-cursor", "push", "expand", "through", "stage-dark", "stage-light", "stage-accent"],
    pace: [
      "A shot lasts 2 to 4 seconds: about 0.8 to arrive, then a hold to read, then the next move.",
      "One thing moves at a time. While the camera travels nothing on screen asks to be read; once there's something to read, the camera is still.",
      "Moves leave gently, cross fast and settle for a long time. Nothing bounces, shakes or turns back.",
    ],
    light: ["One stage for the whole video, dark for a dark interface and light for a light one, so every transition stays in the same room.", "One accent, on one word or control at a time."],
    words: ["Two to five words a line, sentence case, one full stop's worth of thought.", "Say what the viewer can do, never what the product \"is\". No \"revolutionary\", \"seamless\" or \"supercharge\".", "Show a claim within the next shot, or cut it."],
    sound: [
      "Music carries it: percussion or a synth with character, a build and an ending, its beats on the camera moves and its last hit on the name. Never a generic pad on a loop.",
      "Then only sounds with a visible source, best taken from the product's own footage. No whoosh on a camera move, and typing only when it's on screen. Two to four cues in 20 seconds.",
    ],
    leaveOut: ["slams, shakes, glitches, flashes, bounces", "capitals and heavy weights", "more than one typeface family", "dissolves between designed shots", "a second accent colour", "emoji, confetti, sparkles", "stock footage of people at laptops"],
    shape: [
      "First find the thread: one thing that only this product has on its screen, which travels through the film and changes as it goes.",
      "Open on the most striking picture there is, moving from the first frame, with up to five words (2 to 2.5s).",
      "Show the product whole, once, and how it belongs to what we just saw (3s).",
      "One action, large and readable, from start to finish: the camera goes into the display, or the recording fills the frame (3 to 5s).",
      "What that action changed, seen and not only claimed (3 to 5s), then the finished thing, big (2 to 3s).",
      "End card: the thread comes to rest in the name, with one line, still for 1.5s or more.",
      "Between shots, let the thread change into its next form where it can. Push, expand and through are for the joins it can't make.",
    ],
    guide: ".agents/skills/motion/vibes/product-demo.md",
  },
  {
    id: "social-short",
    name: "One-trick social short",
    feel: "A friend grabbing your sleeve: look at this. One visual trick, understood in a second and repeated until you want to see it again.",
    useFor: ["Reels, TikTok and Shorts", "something you made", "small brands and makers", "build and craft videos", "before and after", "teasers"],
    avoidFor: ["website hero videos", "software that needs reading", "family films and weddings", "anything solemn"],
    tags: ["social", "short", "reel", "tiktok", "shorts", "vertical", "hook", "loop", "trick", "match cut", "maker", "craft", "beat", "fast", "playful", "viral"],
    pieces: ["move-anchor", "type-label", "through", "expand"],
    pace: [
      "12 to 20 seconds. The trick happens within 1 to 1.5 seconds, then every two beats, every beat, every half beat.",
      "The anchor, one point on screen, holds the same place all the way through. That's what makes cuts this fast easy to follow.",
      "One moment gets twice the time of its neighbours: the turn, or the finished thing.",
    ],
    light: ["The pictures' own light. One light grade brings the real footage together, with no filters or light leaks.", "Two or three flat colours from the object itself, for the words."],
    words: ["Up to seven words on the first frame, as a friend would say them while handing you the phone. Then one to three at a time.", "One solid label in one place, changed on a cut, readable over anything and inside what the apps leave clear.", "Names and facts from the project, never praise. It has to make sense muted."],
    sound: [
      "The trick has one sound, the thing's own noise, recorded, landing on every repeat to the frame.",
      "Laid-back house or techno, 118 to 130 beats a minute, that nearly stops before its drop: the turn goes there. Marimba, plucks, ukulele and bouncy claps make it a family album. No whooshes, added risers or meme sounds.",
      "Repeats land on the notes the song really plays, which before the drums come in are rarely on every beat.",
    ],
    leaveOut: ["title cards, and a logo in the first three seconds", "a different transition on every cut", "whips, glitches, flashes, spins and shakes", "words that bounce or type themselves on", "blurred copies behind landscape footage", "progress bars, arrows, emoji", "\"wait for it\""],
    shape: [
      "First find the trick: one rule nobody else's product could have, said as \"every time this happens, that happens\". Then the anchor it turns around.",
      "Open on the strangest picture there is, with the line already on it. It's the cover too.",
      "The trick by 1.5s, then again and again, faster, each a bigger surprise, until about halfway.",
      "The turn: it breaks its own rule once. It stops, reverses, or turns out to be real.",
      "How it's really done: hands, tools and the thing itself, in quick cuts on the same anchor (3 to 5s).",
      "The finished thing, still, with its name and one thing to do (1.5 to 2s). Then the trick once more, back into the first frame.",
    ],
    guide: ".agents/skills/motion/vibes/social-short.md",
  },
];

const byId = new Map(INGREDIENTS.map((x) => [x.id, x]));
export const ingredient = (id: string): Ingredient | undefined => byId.get(id);
export const vibeOf = (id: string): Vibe | undefined => VIBES.find((v) => v.id === id);

/** Pieces that match, best first. With a vibe, only the ones that belong in it. */
export function searchIngredients(opts: { query?: string; kind?: IngredientKind; vibe?: string; limit?: number } = {}): Ingredient[] {
  const tokens = sfxQueryTokens(opts.query), raw = opts.query?.trim().toLowerCase() ?? "";
  const vibe = opts.vibe ? vibeOf(opts.vibe) : undefined;
  return INGREDIENTS.map((x, i) => ({ x, i, score: scoreSfxMatch({ ...x, category: x.kind, description: `${x.description} ${x.says}` }, tokens, raw) }))
    .filter(({ x, score }) => score > 0 && (!opts.kind || x.kind === opts.kind) && (!vibe || vibe.pieces.includes(x.id)))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, opts.limit ?? 40)
    .map(({ x }) => x);
}
