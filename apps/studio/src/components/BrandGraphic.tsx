import { brandFromLook, frozen, graphicFields, graphicFromShot, type Knob, type Shot } from "@beatsheet/schema";
import { useState } from "react";
import { openBrandEditor } from "../brands";
import { actions, useProject, useTimeline } from "../store";
import { ModalBackdrop } from "./ModalBackdrop";
import { NumberField, TextField } from "./ui";

function SaveGraphic({ shot, close }: { shot: Shot; close: () => void }) {
  const p = useProject();
  const resolved = useTimeline().shots.find((r) => r.id === shot.id);
  const [name, setName] = useState(shot.label || shot.id);
  const graphic = graphicFromShot(p, shot, name, resolved && resolved.end - resolved.start);
  const fields = graphicFields(graphic);
  const [chosen, setChosen] = useState(graphic.fields ?? []);
  const save = () => {
    actions.edit((d) => {
      const brand = (d.brand ??= brandFromLook(d, false));
      (brand.graphics ??= []).push({ ...graphic, fields: chosen });
    });
    close();
    openBrandEditor(graphic.id);
  };
  return (
    <ModalBackdrop title="Save as brand graphic" onClose={close}>
      <form
        className="modal new-cut"
        style={{ overflowY: "auto" }}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="modal-head">
          <h3>Save as brand graphic</h3>
          <span className="spacer" />
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button disabled={!name.trim()} className="primary">
            Save graphic
          </button>
        </div>
        <label>
          Graphic name
          <input data-initial-focus="true" value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        {!!fields.length && (
          <>
            <strong>Editable each time you insert it</strong>
            {fields.map((key) => (
              <label key={key} className="row" style={{ overflowWrap: "anywhere" }}>
                <input
                  type="checkbox"
                  checked={chosen.includes(key)}
                  onChange={(e) => setChosen(e.target.checked ? [...chosen, key] : chosen.filter((k) => k !== key))}
                />
                {key} <span className="dim">{String(graphic.props?.[key]).slice(0, 80)}</span>
              </label>
            ))}
          </>
        )}
        <p className="dim">
          {p.brand ? "Adds a copy to " + p.brand.name + " in this project." : "Creates a project brand kit from your current look."} Choose Save to library in
          Brand to share it across projects. Each insertion gets its own timing.
        </p>
        {!graphic.component.startsWith("kit:") && (
          <p className="dim">For portable custom scenes, pass media as asset props and import files directly in the scene.</p>
        )}
      </form>
    </ModalBackdrop>
  );
}

export function GraphicControls({ shot }: { shot: Shot }) {
  const p = useProject();
  const [saving, setSaving] = useState(false);
  const locked = frozen(p, shot);
  if (shot.content.kind !== "coded") return null;
  const c = shot.content;
  const control = (key: string, value: unknown, knob?: Knob) => {
    const set = (next: Knob["value"]) =>
      actions.edit((d) => {
        const target = d.shots.find((s) => s.id === shot.id);
        if (target?.content.kind !== "coded" || frozen(d, target)) return;
        if (knob) target.knobs![key]!.value = next;
        else target.content.props = { ...target.content.props, [key]: next };
      });
    return (
      <label key={(knob ? "knob-" : "prop-") + key} className={typeof value === "boolean" ? "check-row" : ""}>
        {knob?.label || key.charAt(0).toUpperCase() + key.slice(1)}
        {typeof value === "boolean" ? (
          <input type="checkbox" disabled={locked} checked={value} onChange={(e) => set(e.target.checked)} />
        ) : typeof value === "number" ? (
          <NumberField disabled={locked} value={value} min={knob?.min} max={knob?.max} step={knob?.step} onCommit={set} />
        ) : (
          <TextField disabled={locked} value={String(value ?? "")} onCommit={set} />
        )}
      </label>
    );
  };
  return (
    <>
      {c.brandFields?.map((key) => control(key, c.props?.[key]))}
      {Object.entries(shot.knobs ?? {})
        .filter(([key]) => !Object.hasOwn(c.props ?? {}, key))
        .map(([key, knob]) => control(key, knob.value, knob))}
      <button onClick={() => setSaving(true)}>Save as brand graphic</button>
      {saving && <SaveGraphic shot={shot} close={() => setSaving(false)} />}
    </>
  );
}
