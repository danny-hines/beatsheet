import { cutView, saveTemplate, templateSlots, type Asset, type TemplateSlot } from "@beatsheet/schema";
import { useMemo, useState } from "react";
import { hideBroken, posterUrl } from "../lib";
import { actions, useStore } from "../store";
import { ModalBackdrop } from "./ModalBackdrop";
import "./cut-templates.css";

/** Keep a snapshot in this project so every cut still uses the same media and look. */
export function CutTemplates({ mode, close }: { mode: "save" | "use"; close: () => void }) {
  const doc = useStore((s) => s.doc)!;
  const current = useStore((s) => s.cutId)!;
  const selected = useStore((s) => s.selection);
  const also = useStore((s) => s.also);
  const saving = mode === "save";
  const [id, setId] = useState(doc.templates?.[0]?.id);
  const template = saving ? undefined : doc.templates?.find((t) => t.id === id);
  const source = useMemo(() => template ? cutView({ ...doc, cuts: [template.source] }) : cutView(doc, current), [doc, current, template]);
  const slots = useMemo(() => templateSlots(source).filter((s) => !template || template.slots.includes(s.id)), [source, template]);
  const [chosen, setChosen] = useState(() => new Set(selected?.kind === "shot" ? [selected.id, ...also] : []));
  const [values, setValues] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const picked = slots.filter((slot) => chosen.has(slot.id));
  const title = saving ? "Save as template" : "Use template";
  const fallback = saving ? source.cut.name : (template?.name ?? "Template") + " · Take " + (doc.cuts.length + 1);
  const unavailable = !saving && (!template || template.slots.length !== slots.length);
  const remove = () => {
    if (!template || !window.confirm(`Delete the template “${template.name}”? All existing cuts will stay in this project.`)) return;
    actions.editFile((file) => {
      file.templates = file.templates?.filter((t) => t.id !== template.id);
      if (!file.templates?.length) delete file.templates;
    });
    close();
  };
  const submit = () => {
    const label = name.trim() || fallback;
    try {
      if (saving) {
        actions.editFile((file) => {
          file.templates = saveTemplate(file, current, label, picked.map((s) => s.id)).templates;
        });
      } else if (template) {
        actions.cutFromTemplate(template.id, label, Object.fromEntries(slots.map((s) => [s.id, values[s.id] ?? s.value])));
      }
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t use this template.");
    }
  };

  return (
    <ModalBackdrop title={title} onClose={close}>
      <form className="modal cut-templates" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <div className="modal-head">
          <h3>{title}</h3><span className="spacer" />
          <button type="button" onClick={close}>Cancel</button>
          <button className="primary" disabled={saving ? !picked.length : unavailable}>{saving ? "Save template" : "Create cut"}</button>
        </div>
        {!saving && <div className="template-picker">
          <select aria-label="Saved template" value={id} onChange={(e) => { setId(e.target.value); setValues({}); setError(""); }}>
            {doc.templates?.map((t) => <option key={t.id} value={t.id}>{t.name} · {t.id}</option>)}
          </select>
          <button type="button" className="link danger" onClick={remove}>Delete template</button>
        </div>}
        <label className="template-picker">{saving ? "Template name" : "New cut name"}
          <input data-initial-focus="true" placeholder={fallback} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="dim">
          {saving
            ? "Choose what you’ll replace next time. This project keeps a copy of the cut with its timing, formats and sound. Locked shots stay fixed in the template."
            : "Choose replacements from this project or keep the originals. You’ll get a new cut with the same timing and formats, ready for fresh notes."}
        </div>
        <div className="template-picker">
          <strong>{source.cut.name} · {source.formats.map((f) => f.label).join(" / ")}</strong>
          <span className="spacer" />
          {saving && slots.length > 0 && <>
            <span>{picked.length} selected</span>
            <button type="button" className="link" onClick={() => setChosen(new Set(picked.length === slots.length ? [] : slots.map((s) => s.id)))}>
              {picked.length === slots.length ? "Clear" : "Select all"}
            </button>
          </>}
        </div>
        {error && <div className="warn" role="alert">{error}</div>}
        <div className="dialog-body">
          {unavailable ? <div className="warn">Some original material is unavailable. Check the source media before using this template.</div>
            : !slots.length ? <div className="dim">This cut has no replaceable shots. Try a cut with unlocked text, images or clips that don’t rely on tracking or sync points.</div>
            : slots.map((slot) => {
              const value = values[slot.id] ?? slot.value;
              return (
                <label key={slot.id} className="template-slot">
                  {saving && <input type="checkbox" checked={chosen.has(slot.id)} onChange={(e) => {
                    const next = new Set(chosen);
                    if (e.target.checked) next.add(slot.id);
                    else next.delete(slot.id);
                    setChosen(next);
                  }} />}
                  {slot.kind !== "text" && <img key={value} src={posterUrl(doc.id, value)} loading="lazy" alt="" onError={hideBroken} />}
                  <span>
                    <strong>{slot.label}</strong>
                    <span className="dim small">{slot.kind}{slot.minDuration != null && ` · at least ${Math.ceil(slot.minDuration * 100) / 100}s`}</span>
                  </span>
                  {saving
                    ? <span className="dim">{slot.kind === "text" ? value : doc.assets.find((a) => a.id === value)?.label ?? value}</span>
                    : <Replacement slot={slot} assets={doc.assets} value={value} set={(v) => { setValues({ ...values, [slot.id]: v }); setError(""); }} />}
                </label>
              );
            })}
        </div>
      </form>
    </ModalBackdrop>
  );
}

function Replacement({ slot, assets, value, set }: { slot: TemplateSlot; assets: Asset[]; value: string; set: (value: string) => void }) {
  if (slot.kind === "text") return <textarea aria-label={slot.label} value={value} onChange={(e) => set(e.target.value)} rows={2} required />;
  return (
    <select aria-label={slot.label} value={value} onChange={(e) => set(e.target.value)}>
      {assets.filter((a) => a.kind === slot.kind && !a.cutout).map((a) => {
        const short = a.kind === "video" && (a.duration == null || a.duration < (slot.minDuration ?? 0) - 1e-6);
        return (
          <option key={a.id} value={a.id} disabled={short}>
            {a.label ?? a.id}{a.id === slot.value ? " (original)" : ""}{short ? a.duration == null ? " · unknown length" : " · too short" : ""}
          </option>
        );
      })}
    </select>
  );
}
