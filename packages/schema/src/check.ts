/** Loading and integrity checks: schema validation plus the cross-references a schema can't express. */
import { BlenderSceneProps, checkBlenderMedia } from "./show-kit.ts";
import { cutView, upgrade } from "./cuts.ts";
import { brandAssetIds, brandGraphics, graphicFields } from "./brand.ts";
import { CAST_ID, lookAssets } from "./make.ts";
import { isBuiltinSfx } from "./sfx.ts";
import { LibraryFile, noteShots, pictureOf, ProjectFile, type Anchor, type Project } from "./types.ts";

export type CheckIssue = { path: string; message: string };

/** Reads a project file, upgrading one from before cuts. */
export function parseFile(input: unknown): { ok: true; file: ProjectFile } | { ok: false; issues: CheckIssue[] } {
  const r = ProjectFile.safeParse(upgrade(input));
  if (!r.success) {
    return { ok: false, issues: r.error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message })) };
  }
  return { ok: true, file: r.data };
}

/** Every id the project refers to must exist, in the shared material and in every cut. An empty list means it's consistent. */
export function checkReferences(file: ProjectFile): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const seen = new Set<string>();
  for (const c of file.cuts) {
    if (seen.has(c.id)) issues.push({ path: "cuts", message: `duplicate cut id "${c.id}"` });
    seen.add(c.id);
  }
  const sources = new Set(file.sources.map((s) => s.id));
  file.assets.forEach((a, i) => a.source && !sources.has(a.source) && issues.push({ path: `assets.${i}.source`, message: `unknown source "${a.source}"` }));
  const assetIds = new Set(file.assets.map((a) => a.id));
  file.assets.forEach((a, i) => a.cutout && !assetIds.has(a.cutout.of) && issues.push({ path: `assets.${i}.cutout.of`, message: `unknown asset "${a.cutout.of}"` }));
  file.assets.forEach((a, i) => a.version && !assetIds.has(a.version.of) && issues.push({ path: `assets.${i}.version.of`, message: `unknown asset "${a.version.of}"` }));
  file.cuts.forEach((c, i) => {
    for (const issue of checkCut(cutView(file, c.id))) {
      // Shared parts are checked once, with the first cut.
      const shared = issue.path.startsWith("assets") || issue.path.startsWith("brand");
      if (i > 0 && shared) continue;
      issues.push({ ...issue, path: shared ? issue.path : `cuts.${i}.${issue.path}` });
    }
  });
  return issues;
}

/** The references inside one cut (with the shared assets it points at). */
export function checkCut(p: Project): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });

  const ids = {
    formats: new Set(p.formats.map((f) => f.id)),
    assets: new Set(p.assets.map((a) => a.id)),
    tracks: new Set(p.tracks.map((t) => t.id)),
    shots: new Set(p.shots.map((s) => s.id)),
    lines: new Set(p.voice?.lines.map((l) => l.id) ?? []),
    cues: new Set(p.music?.cues.map((c) => c.id) ?? []),
    markers: new Set(p.markers?.map((m) => m.id) ?? []),
    sections: new Set(p.assets.flatMap((a) => a.sections ?? []).map((s) => s.id)),
  };
  const dupes = (name: string, list: { id: string }[]) => {
    const seen = new Set<string>();
    for (const x of list) {
      if (seen.has(x.id)) add(name, `duplicate id "${x.id}"`);
      seen.add(x.id);
    }
  };
  dupes("formats", p.formats);
  dupes("assets", p.assets);
  dupes("tracks", p.tracks);
  dupes("shots", p.shots);
  dupes("voice.lines", p.voice?.lines ?? []);
  dupes("music.cues", p.music?.cues ?? []);
  dupes("notes", p.notes);
  dupes("markers", p.markers ?? []);
  dupes("sfx", p.sfx ?? []);
  dupes("cast", p.cast ?? []);

  // Cast and sets: their pictures and where they're seen are the project's own, and a variant is named once.
  const castIds = new Set<string>();
  p.cast?.forEach((m, i) => {
    castIds.add(m.id);
    if (!CAST_ID.test(m.id)) add(`cast.${i}.id`, `"${m.id}" can't follow an @: use lowercase letters, numbers and dashes`);
    [...lookAssets(m), ...(m.variants ?? []).flatMap(lookAssets)].forEach((a) => ids.assets.has(a) || add(`cast.${i}`, `unknown asset "${a}"`));
    m.seen?.forEach((s, j) => {
      const a = p.assets.find((x) => x.id === s.asset);
      if (!a) add(`cast.${i}.seen.${j}`, `unknown asset "${s.asset}"`);
      else if (s.subject && !a.subjects?.some((x) => x.id === s.subject)) add(`cast.${i}.seen.${j}`, `"${s.asset}" has no subject "${s.subject}"`);
    });
    m.heard?.forEach((h, j) => {
      const a = p.assets.find((x) => x.id === h.asset);
      if (!a) add(`cast.${i}.heard.${j}`, `unknown asset "${h.asset}"`);
      else if (!a.transcript) add(`cast.${i}.heard.${j}`, `"${h.asset}" hasn't been transcribed`);
    });
    if (m.voiceSample && !ids.assets.has(m.voiceSample)) add(`cast.${i}.voiceSample`, `unknown asset "${m.voiceSample}"`);
    if (m.scaleVideo && !ids.assets.has(m.scaleVideo)) add(`cast.${i}.scaleVideo`, `unknown asset "${m.scaleVideo}"`);
    m.scaleVideos?.forEach((a, j) => ids.assets.has(a) || add(`cast.${i}.scaleVideos.${j}`, `unknown asset "${a}"`));
    dupes(`cast.${i}.variants`, m.variants ?? []);
    dupes(`cast.${i}.views`, m.views ?? []);
    m.views?.forEach((vw, k) => {
      if (!CAST_ID.test(vw.id)) add(`cast.${i}.views.${k}.id`, `"${vw.id}" can't follow a colon: use lowercase letters, numbers and dashes`);
      if (m.kind === "place") castIds.add(`${m.id}:${vw.id}`);
    });
    m.variants?.forEach((v, j) => {
      castIds.add(`${m.id}/${v.id}`);
      dupes(`cast.${i}.variants.${j}.views`, v.views ?? []);
      v.views?.forEach((vw, k) => {
        if (!CAST_ID.test(vw.id)) add(`cast.${i}.variants.${j}.views.${k}.id`, `"${vw.id}" can't follow a colon: use lowercase letters, numbers and dashes`);
        if (m.kind === "place") castIds.add(`${m.id}/${v.id}:${vw.id}`);
      });
      if (m.kind === "place") {
        m.views?.forEach((vw) => castIds.add(`${m.id}/${v.id}:${vw.id}`));
      }
    });
  });
  // A style is named by a style entry in the cast: the look's, and any cast member's own.
  const isStyle = (id: string) => p.cast?.some((m) => m.id === id && m.kind === "style");
  p.cast?.forEach((m, i) => m.style && !isStyle(m.style) && add(`cast.${i}.style`, `no style "${m.style}" in the cast`));
  if (p.look?.style && !isStyle(p.look.style)) add("look.style", `no style "${p.look.style}" in the cast`);
  // A shared outfit link points to a wardrobe cast entry (or one of its variants: "doublet/bloodied").
  const isWardrobe = (ref: string) => {
    const [wid, vid] = ref.split("/") as [string, string?];
    const w = p.cast?.find((m) => m.id === wid && m.kind === "wardrobe");
    return !!w && (!vid || !!w.variants?.some((v) => v.id === vid));
  };
  p.cast?.forEach((m, i) => {
    if (m.outfit && !isWardrobe(m.outfit)) add(`cast.${i}.outfit`, `no wardrobe "${m.outfit}" in the cast`);
    m.variants?.forEach((v, j) => v.outfit && !isWardrobe(v.outfit) && add(`cast.${i}.variants.${j}.outfit`, `no wardrobe "${v.outfit}" in the cast`));
  });

  const formats = (path: string, list: string[] | undefined) => {
    for (const f of list ?? []) if (!ids.formats.has(f)) add(path, `unknown format "${f}"`);
  };
  const anchor = (path: string, a: Anchor | undefined) => {
    if (!a) return;
    if ((a.kind === "line" || a.kind === "word") && !ids.lines.has(a.line)) add(path, `unknown line "${a.line}"`);
    if ((a.kind === "shot" || a.kind === "moment" || a.kind === "scene-event") && !ids.shots.has(a.shot)) add(path, `unknown shot "${a.shot}"`);
    if (a.kind === "section" && !ids.sections.has(a.section)) add(path, `unknown section "${a.section}"`);
    if (a.kind === "beat" && a.from && !ids.sections.has(a.from)) add(path, `unknown section "${a.from}"`);
    if (a.kind === "marker" && !ids.markers.has(a.marker)) add(path, `unknown marker "${a.marker}"`);
  };

  p.voice?.lines.forEach((l, i) => {
    formats(`voice.lines.${i}.only`, l.only);
    formats(`voice.lines.${i}.gaps`, Object.keys(l.gaps ?? {}));
    if (l.speaker && !p.cast?.some((m) => m.id === l.speaker && m.kind === "character")) add(`voice.lines.${i}.speaker`, `no character "${l.speaker}" in the cast`);
  });
  p.music?.cues.forEach((c, i) => {
    const path = `music.cues.${i}`;
    if (!ids.assets.has(c.asset)) add(path, `unknown asset "${c.asset}"`);
    formats(`${path}.only`, c.only);
    anchor(`${path}.sync.at`, c.sync?.at);
    anchor(`${path}.start`, c.start);
    anchor(`${path}.end`, c.end);
  });
  p.shots.forEach((s, i) => {
    const path = `shots.${i}`;
    if (!ids.tracks.has(s.track)) add(path, `unknown track "${s.track}"`);
    formats(`${path}.only`, s.only);
    anchor(`${path}.start`, s.start);
    anchor(`${path}.end`, s.end);
    const c = s.content;
    if (c.kind === "coded" && c.component === "kit:BlenderScene") {
      try {
        const props = BlenderSceneProps.parse(c.props);
        // Anchored shot lengths are checked at render time for the active format.
        checkBlenderMedia(p.assets, props, s.duration);
      } catch (e) {
        add(path + ".content.props", e instanceof Error ? e.message : String(e));
      }
    }
    if (c.kind === "clip") {
      if (!ids.assets.has(c.asset)) add(path, `unknown asset "${c.asset}"`);
      anchor(`${path}.content.sync.at`, c.sync?.at);
      if (c.version) {
        const v = p.assets.find((a) => a.id === c.version);
        if (!v) add(`${path}.content.version`, `unknown asset "${c.version}"`);
        else if (v.version?.of !== c.asset) add(`${path}.content.version`, `"${c.version}" isn't a version of "${c.asset}"`);
      }
    }
    // Effects and reframes that follow a subject need it found on the picture first (find_subjects or track_subject):
    // a clip's footage, or a generated shot's chosen take.
    const pic = pictureOf(c);
    if (pic) {
      const subjects = new Set(p.assets.find((a) => a.id === pic.asset)?.subjects?.map((x) => x.id) ?? []);
      pic.effects?.forEach((e, j) => subjects.has(e.subject) || add(`${path}.content.effects.${j}.subject`, `"${pic.asset}" has no subject "${e.subject}"`));
      for (const [fmt, r] of Object.entries(pic.reframe ?? {}))
        if (r.follow && !subjects.has(r.follow)) add(`${path}.content.reframe.${fmt}.follow`, `"${pic.asset}" has no subject "${r.follow}"`);
      formats(`${path}.content.reframe`, Object.keys(pic.reframe ?? {}));
    }
    if (c.kind === "generated") {
      for (const a of [...(c.takes ?? []), ...(c.take ? [c.take] : []), ...(c.refs ?? []), ...(c.start ? [c.start] : []), ...(c.end ? [c.end] : [])])
        if (!ids.assets.has(a)) add(path, `unknown asset "${a}"`);
      if (c.take && c.takes && !c.takes.includes(c.take)) add(path, `take "${c.take}" is not in takes`);
      c.cast?.forEach((id) => castIds.has(id) || add(`${path}.content.cast`, `no cast member "${id}"`));
      c.audioRefs?.forEach((a, j) => {
        if (a.kind === "voice") {
          if (!castIds.has(a.cast)) add(`${path}.content.audioRefs.${j}.cast`, `no cast member "${a.cast}"`);
          if (!ids.assets.has(a.asset)) add(`${path}.content.audioRefs.${j}.asset`, `unknown asset "${a.asset}"`);
        } else if (a.kind === "asset") {
          if (!ids.assets.has(a.asset)) add(`${path}.content.audioRefs.${j}.asset`, `unknown asset "${a.asset}"`);
        } else if (a.kind === "speech") {
          for (const l of a.lines) if (!ids.lines.has(l)) add(`${path}.content.audioRefs.${j}.lines`, `unknown line "${l}"`);
        }
      });
      c.videoRefs?.forEach((v, j) => {
        if (!ids.assets.has(v.asset)) add(`${path}.content.videoRefs.${j}.asset`, `unknown asset "${v.asset}"`);
        if ((v.kind === "cast-video" || v.kind === "prop-scale" || v.kind === "set-tour") && !castIds.has(v.cast)) add(`${path}.content.videoRefs.${j}.cast`, `no cast member "${v.cast}"`);
      });
      if (c.extend && !ids.assets.has(c.extend.asset)) add(`${path}.content.extend.asset`, `unknown asset "${c.extend.asset}"`);
    }
  });
  p.sfx?.forEach((c, i) => {
    if (!isBuiltinSfx(c.sound) && !ids.assets.has(c.sound)) add(`sfx.${i}.sound`, `"${c.sound}" is neither a built-in sound nor an asset`);
    formats(`sfx.${i}.only`, c.only);
    anchor(`sfx.${i}.at`, c.at);
    anchor(`sfx.${i}.end`, c.end);
    c.env?.forEach((pt, j) => anchor(`sfx.${i}.env.${j}.at`, pt.at));
  });
  if (p.look?.logo && !ids.assets.has(p.look.logo)) add("look.logo", `unknown asset "${p.look.logo}"`);
  if (p.brand) {
    for (const id of brandAssetIds(p.brand)) if (!ids.assets.has(id)) add("brand", `unknown asset "${id}"`);
    for (const [role, id] of Object.entries(p.brand.logos ?? {})) {
      if (id && p.assets.find(a => a.id === id)?.kind !== "image") add("brand.logos."+role, "A logo must be an image");
    }
    const sound = p.brand.sound;
    if (sound && !p.assets.some(a => a.id === sound && ["audio","sfx","music","voice"].includes(a.kind))) add("brand.sound","Choose an audio asset");
    const taken = new Set(brandGraphics().map(g => g.id));
    p.brand.graphics?.forEach((g,i) => {
      if (taken.has(g.id)) add(`brand.graphics.${i}.id`, "Duplicate graphic id "+g.id);
      taken.add(g.id);
      const valid = graphicFields(g);
      for (const k of g.fields ?? []) if (!valid.includes(k)) add(`brand.graphics.${i}.fields`, "Unknown or non-editable field "+k);
    });
  }
  p.markers?.forEach((m, i) => anchor(`markers.${i}.at`, m.at));
  anchor("end", p.end);
  p.notes.forEach((n, i) => {
    const t = n.target;
    const path = `notes.${i}.target`;
    for (const id of noteShots(t)) if (!ids.shots.has(id)) add(path, `unknown shot "${id}"`);
    if ((t.kind === "line" || t.kind === "word") && !ids.lines.has(t.line)) add(path, `unknown line "${t.line}"`);
    if (t.kind === "asset" && !ids.assets.has(t.asset)) add(path, `unknown asset "${t.asset}"`);
    if (t.kind === "cue" && !ids.cues.has(t.cue)) add(path, `unknown cue "${t.cue}"`);
    if (t.kind === "section" && !ids.sections.has(t.section)) add(path, `unknown section "${t.section}"`);
  });
  return issues;
}

/** Parses a workspace shared library file (library.json). */
export function parseLibrary(input: unknown): { ok: true; file: LibraryFile } | { ok: false; issues: CheckIssue[] } {
  const r = LibraryFile.safeParse(input);
  if (!r.success) {
    return { ok: false, issues: r.error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message })) };
  }
  return { ok: true, file: r.data };
}

/** Validates internal referential integrity of a workspace shared library file. */
export function checkLibrary(file: LibraryFile): CheckIssue[] {
  const issues: CheckIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });
  const assetIds = new Set<string>();
  for (const a of file.assets) {
    if (assetIds.has(a.id)) add("assets", `duplicate id "${a.id}"`);
    assetIds.add(a.id);
  }
  const castIds = new Set<string>();
  for (const m of file.cast) {
    if (castIds.has(m.id)) add("cast", `duplicate id "${m.id}"`);
    castIds.add(m.id);
  }
  const isStyle = (id: string) => file.cast.some((m) => m.id === id && m.kind === "style");
  const isWardrobe = (ref: string) => {
    const [wid, vid] = ref.split("/") as [string, string?];
    const w = file.cast.find((m) => m.id === wid && m.kind === "wardrobe");
    return !!w && (!vid || !!w.variants?.some((v) => v.id === vid));
  };
  file.cast.forEach((m, i) => {
    if (!CAST_ID.test(m.id)) add(`cast.${i}.id`, `"${m.id}" can't follow an @: use lowercase letters, numbers and dashes`);
    [...lookAssets(m), ...(m.variants ?? []).flatMap(lookAssets)].forEach((a) => assetIds.has(a) || add(`cast.${i}`, `unknown asset "${a}"`));
    m.seen?.forEach((s, j) => {
      const a = file.assets.find((x) => x.id === s.asset);
      if (!a) add(`cast.${i}.seen.${j}`, `unknown asset "${s.asset}"`);
      else if (s.subject && !a.subjects?.some((x) => x.id === s.subject)) add(`cast.${i}.seen.${j}`, `"${s.asset}" has no subject "${s.subject}"`);
    });
    if (m.voiceSample && !assetIds.has(m.voiceSample)) add(`cast.${i}.voiceSample`, `unknown asset "${m.voiceSample}"`);
    if (m.scaleVideo && !assetIds.has(m.scaleVideo)) add(`cast.${i}.scaleVideo`, `unknown asset "${m.scaleVideo}"`);
    m.scaleVideos?.forEach((a, j) => assetIds.has(a) || add(`cast.${i}.scaleVideos.${j}`, `unknown asset "${a}"`));
    const seenVariants = new Set<string>();
    m.variants?.forEach((v) => {
      if (seenVariants.has(v.id)) add(`cast.${i}.variants`, `duplicate id "${v.id}"`);
      seenVariants.add(v.id);
    });
    if (m.style && !isStyle(m.style)) add(`cast.${i}.style`, `no style "${m.style}" in the library`);
    if (m.outfit && !isWardrobe(m.outfit)) add(`cast.${i}.outfit`, `no wardrobe "${m.outfit}" in the library`);
    m.variants?.forEach((v, j) => v.outfit && !isWardrobe(v.outfit) && add(`cast.${i}.variants.${j}.outfit`, `no wardrobe "${v.outfit}" in the library`));
  });
  return issues;
}
