/** Read-only context for directing a take. Only the provider request built in make.ts goes to a service. */
import {
  CATALOG, describeAnchor, draftOf, modelDirection, noteShots, referenceVideoSeconds, resolveTimeline, shotContentSummary, takeLead,
  type Project, type ResolvedShot, type Timeline,
} from "@beatsheet/schema";
import { absentFrom, assertSpendable, isOpen, listJobs, previewTake, spentThisTurn, turnBudget, type MakeAsk } from "./make.ts";
import { loadProject } from "./store.ts";

const round = (n: number) => Math.round(n * 1000) / 1000;

function shotContext(p: Project, timeline: Timeline, id: string) {
  const shot = p.shots.find((s) => s.id === id);
  if (!shot) return undefined;
  const track = timeline.shots.filter((s) => s.track === shot.track && Number.isFinite(s.start) && s.end > s.start).sort((a, b) => a.start - b.start);
  const i = track.findIndex((s) => s.id === id);
  const current = track[i];
  const neighbor = (rs?: ResolvedShot) => {
    const s = rs && p.shots.find((x) => x.id === rs.id);
    return s && { id: s.id, intent: s.intent?.slice(0, 300), content: shotContentSummary(s, p).slice(0, 300) };
  };
  const c = shot.content;
  const selected = c.kind === "generated" ? c.take : undefined;
  const draft = draftOf(p.assets.find((a) => a.id === selected), CATALOG);
  const notes = p.notes.filter((n) => noteShots(n.target).includes(id) && n.status !== "done" && n.status !== "dismissed");
  return {
    id, intent: shot.intent, label: shot.label, selected,
    ...(draft?.ok ? { reusableDraft: { fromDraft: selected, via: draft.route, expiresAt: draft.expiresAt } } : {}),
    ...(notes.length ? { notes: notes.slice(0, 6).map((n) => ({ id: n.id, text: n.text.slice(0, 350) })) } : {}),
    duration: current && round(current.end - current.start),
    ...(current ? {
      start: round(current.start),
      anchor: shot.start && describeAnchor(shot.start, p),
      previous: neighbor(track[i - 1]), next: neighbor(track[i + 1]),
      narration: timeline.lines.filter((l) => l.start < current.end && l.end > current.start).slice(0, 8)
        .map((l) => ({ line: l.id, text: l.text.slice(0, 300), offset: round(l.start - current.start) })),
      music: timeline.sections.filter((s) => s.start < current.end && s.end > current.start).slice(0, 8)
        .map((s) => ({ section: s.label, offset: round(s.start - current.start) })),
    } : { timing: "No resolved span in this format. Check the shot's timing and format before making a take." }),
  };
}

/** One cut per MCP request. Keep failed comparisons useful, while applying generate's all-or-nothing checks. */
export function planGeneration(projectId: string, asks: MakeAsk[], anyway = false) {
  const { project: p } = loadProject(projectId, asks[0]?.cut);
  const timeline = resolveTimeline(p);
  const shots = [...new Set(asks.flatMap((a) => a.shot ? [a.shot] : []))].map((id) => shotContext(p, timeline, id)).filter((s) => s !== undefined);
  const open = listJobs(projectId).filter(isOpen);
  const missing = anyway ? [] : absentFrom(projectId, asks);
  const plans = asks.map((ask) => {
    try {
      const { req, fit, take: { ask: _ask, ...take } } = previewTake(projectId, ask);
      const model = CATALOG.find((m) => m.id === fit.model)!;
      const route = model.routes.find((r) => r.via === fit.route && Object.values(r.endpoints).includes(fit.endpoint));
      const warnings: string[] = [];
      const refSeconds = route && referenceVideoSeconds(route, req);
      if (refSeconds && route?.price.camera && !route.price.camera.takeOnly && !req.draft)
        warnings.push(`Estimate includes ${refSeconds}s of reference video per take. Trim references to the useful action.`);
      const context = shots.find((s) => s.id === ask.shot);
      const pending = open.filter((j) => j.cut === take.cut && j.op === ask.op &&
        ((ask.shot && j.shot === ask.shot) || (ask.sheet && j.sheet === ask.sheet)));
      if (pending.length) warnings.push(`Check jobs ${pending.map((j) => j.id).join(", ")} already in progress before ordering more takes.`);
      if (ask.op === "video" && !req.draft) {
        if (route?.endpoints.edit === fit.endpoint)
          warnings.push("The edit can be about 0.2s shorter than the source. Check the last frames and audio sync before replacing the shot.");
        if (model.takes.maxTotalRefs && take.pictures.some((pic) => pic.composite))
          warnings.push("This plan uses combined face and outfit references. Check the picture order and character roles before generating.");
        if (fit.model.startsWith("flux-3.1") && req.quality === "final")
          warnings.push("FLUX upscales 720p to deliver 1080p. A new generation can change the approved performance.");
        if (ask.start && !take.pictures.some((pic) => pic.as === "start")) warnings.push("The start is not locked in this mode. Check the pictures and their roles.");
        if (ask.end && !take.pictures.some((pic) => pic.as === "end")) warnings.push("The end frame will not be sent in this mode.");
        if (context?.reusableDraft) warnings.push(`To keep the selected performance, finalize with fromDraft: "${context.selected}" instead of re-rolling.`);
      }
      const lead = !req.draft && fit.seconds !== undefined && req.seconds !== undefined
        ? takeLead({ ...req, seconds: fit.seconds, shotSeconds: req.seconds }, fit.seconds, (id) => p.assets.find((a) => a.id === id)?.duration)
        : undefined;
      if (lead !== undefined && context?.duration && fit.seconds! - lead + 0.001 < context.duration)
        warnings.push("The take may run out before the cut. Check duration and source handles.");
      return {
        ok: true as const, ...take, via: fit.route, quality: req.quality, requestedSeconds: req.seconds, referenceVideoSeconds: refSeconds,
        sourceIn: lead === undefined ? undefined : round(lead),
        waitSeconds: fit.wait, routeNote: fit.note, commercial: fit.commercial, otherRoutes: fit.also,
        direction: modelDirection(model, route, req, fit), warnings,
      };
    } catch (err) {
      const model = CATALOG.find((m) => m.id === ask.model);
      return {
        ok: false as const, shot: ask.shot, sheet: ask.sheet, model: ask.model, via: ask.via,
        error: err instanceof Error ? err.message : String(err),
        direction: model && modelDirection(model, model.routes.find((r) => r.via === ask.via)),
      };
    }
  });
  const complete = plans.every((plan) => plan.ok);
  const known = plans.every((plan) => plan.ok && plan.usd !== undefined);
  const subtotal = round(plans.reduce((sum, plan) => sum + (plan.ok ? plan.usd ?? 0 : 0), 0));
  const remaining = turnBudget() - spentThisTurn(projectId);
  const blockers = [];
  if (!complete) blockers.push("Generate starts the whole batch together. Remove or correct failed requests first.");
  if (missing.length) blockers.push("Some cast may be missing from the frames. Check them or attach the necessary references with includeCastRefs.");
  try {
    assertSpendable(subtotal, { spendable: remaining });
  } catch (err) {
    blockers.push(err instanceof Error ? err.message : String(err));
  }
  return {
    preview: true, ready: !blockers.length, blockers, missing,
    estimatedUsd: known ? subtotal : null, remainingTurnUsd: round(Math.max(0, remaining)),
    context: { cut: p.cut.id, format: timeline.format, goal: p.brief.goal, purpose: p.spec.purpose,
      audience: p.spec.audience ?? p.brief.audience, tone: p.spec.tone ?? p.brief.tone, shots },
    plans,
  };
}
