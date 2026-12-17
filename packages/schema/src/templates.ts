/** Reuse an edit in its project. The cut is a snapshot, while media and the look stay shared. */
import { checkCut } from "./check.ts";
import { cutIdFor, cutView } from "./cuts.ts";
import { eachAnchor, frozen } from "./edit.ts";
import { resolveTimeline, type ResolvedShot } from "./resolve.ts";
import { compareTiming } from "./timing.ts";
import { pictureOf, type Cut, type Project, type ProjectFile } from "./types.ts";

export type TemplateSlot = {
  id: string;
  label: string;
  kind: "video" | "image" | "text";
  value: string;
  /** Minimum replacement file length in source seconds, including the trim and playback speed. */
  minDuration?: number;
};

/** Longest time each shot plays across its formats. A dissolve needs the outgoing clip under the incoming one. */
function shotLengths(p: Project) {
  const lengths = new Map<string, number>();
  const shots = new Map(p.shots.map((s) => [s.id, s]));
  for (const format of p.formats) {
    const next = new Map<string, ResolvedShot>();
    for (const r of resolveTimeline(p, format.id).shots.reverse()) {
      if (!(r.end > r.start)) {
        lengths.set(r.id, NaN);
        continue;
      }
      const incoming = next.get(r.track);
      const transition = incoming && Math.abs(incoming.start - r.end) < 0.01 ? shots.get(incoming.id)?.transition : undefined;
      const tail = transition?.kind === "dissolve" ? Math.max(0.05, transition.duration ?? 0.5) : 0;
      lengths.set(r.id, Math.max(lengths.get(r.id) ?? 0, r.end - r.start + tail));
      next.set(r.track, r);
    }
  }
  return lengths;
}

/** Only offer shots whose contents can change without changing another shot's timing or subject tracking. */
export function templateSlots(p: Project): TemplateSlot[] {
  if (p.stages.assemble.locked || p.stages.craft.locked) return [];
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  const fixed = new Set<string>();
  eachAnchor(p, (a) => {
    if (a.kind === "moment") fixed.add(a.shot);
  });
  // A cut-out follows its original shot's crop and source time.
  const underlays = new Set(p.shots.map((s) => assets.get(pictureOf(s.content)?.asset ?? "")?.cutout?.of));
  const lengths = shotLengths(p);
  const slots: TemplateSlot[] = [];
  for (const s of p.shots) {
    const length = lengths.get(s.id);
    if (frozen(p, s) || fixed.has(s.id) || length === undefined || !Number.isFinite(length)) continue;
    const c = s.content;
    if (c.kind === "text" && !p.stages.structure.locked) {
      slots.push({ id: s.id, label: s.label ?? s.id, kind: "text", value: c.text });
    }
    if (c.kind !== "clip" || c.sync || c.version || c.freeze || c.ramp || c.lead || c.trail || (c.in ?? 0) < 0) continue;
    if (c.effects?.length || Object.values(c.reframe ?? {}).some((r) => r.follow)) continue;
    const a = assets.get(c.asset);
    if (!a || a.cutout || underlays.has(a.id) || (a.kind !== "video" && a.kind !== "image")) continue;
    if (a.kind === "video" && (p.stages.sound.locked || (p.stages.structure.locked && a.transcript))) continue;
    const slot: TemplateSlot = { id: s.id, label: s.label ?? a.label ?? s.id, kind: a.kind, value: a.id };
    if (a.kind === "video") slot.minDuration = (c.in ?? 0) + length * (c.speed ?? 1);
    slots.push(slot);
  }
  return slots;
}

function selectedSlots(p: Project, ids: string[]) {
  if (!ids.length) throw new Error("Choose at least one shot to replace.");
  if (new Set(ids).size !== ids.length) throw new Error("Choose each shot only once.");
  const available = new Map(templateSlots(p).map((slot) => [slot.id, slot]));
  return ids.map((id) => {
    const slot = available.get(id);
    if (!slot) throw new Error(`Shot "${id}" cannot be replaced. Check the original media, timing and locks.`);
    return slot;
  });
}

export function saveTemplate(file: ProjectFile, from: string, name: string, slots: string[]): ProjectFile {
  const source = file.cuts.find((c) => c.id === from);
  if (!source) throw new Error(`No cut "${from}"`);
  if (!name.trim()) throw new Error("Name the template.");
  selectedSlots(cutView(file, from), slots);
  const id = cutIdFor(file, name, "templates");
  const template = { id, name: name.trim(), source: structuredClone({ ...source, notes: [] }), slots: [...slots] };
  return { ...file, templates: [...(file.templates ?? []), template] };
}

/** Replace only the selected fields in an independent cut. A stale template can never edit the original. */
export function useTemplate(file: ProjectFile, templateId: string, name: string, replacements: Record<string, string>): { file: ProjectFile; cut: Cut } {
  const template = file.templates?.find((t) => t.id === templateId);
  if (!template) throw new Error(`No template "${templateId}"`);
  if (!name.trim()) throw new Error("Name the new cut.");
  const before = cutView({ ...file, cuts: [template.source] });
  const slots = selectedSlots(before, template.slots);
  for (const id of Object.keys(replacements)) {
    if (!template.slots.includes(id)) throw new Error(`Shot "${id}" is not a slot in this template.`);
  }
  const cut: Cut = {
    ...structuredClone(template.source),
    id: cutIdFor(file, name),
    name: name.trim(),
    origin: { by: "you", from: file.cuts.find((c) => c.id === template.source.id)?.id, note: `From template “${template.name}”` },
    notes: [],
  };
  const shots = new Map(cut.shots.map((s) => [s.id, s]));
  const assets = new Map(file.assets.map((a) => [a.id, a]));
  for (const slot of slots) {
    const value = replacements[slot.id];
    if (!Object.hasOwn(replacements, slot.id) || typeof value !== "string" || !value.trim()) throw new Error(`Fill in “${slot.label}”.`);
    const c = shots.get(slot.id)!.content;
    if (c.kind === "text") c.text = value;
    if (c.kind === "clip") {
      const asset = assets.get(value);
      if (!asset || asset.kind !== slot.kind || asset.cutout) throw new Error(`Choose ${slot.kind === "image" ? "an image" : "a video"} for “${slot.label}”.`);
      if (slot.minDuration !== undefined && (asset.duration === undefined || asset.duration + 1e-6 < slot.minDuration)) {
        throw new Error(`“${slot.label}” needs at least ${Math.ceil(slot.minDuration * 100) / 100}s of video including the source trim.`);
      }
      c.asset = value;
    }
  }
  const after = cutView({ ...file, cuts: [cut] });
  const problem = checkCut(after)[0];
  if (problem) throw new Error(`Check ${problem.path} in this template. ${problem.message}`);
  const changed = compareTiming(before, after).find((f) => f.changed);
  if (changed) throw new Error(`Replacement changes timing in ${changed.label}. ${changed.errors[0]?.message ?? "Check the shot anchors."}`);
  return { file: { ...file, cuts: [...file.cuts, cut] }, cut };
}
