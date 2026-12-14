import { slugify, type Brand, type Project } from "@beatsheet/schema";
import { NEUTRAL } from "@beatsheet/video";
import { useRef, useState } from "react";
import { pickPath } from "../lib";
import { siteAddress } from "../brandDraft";
import { uploadBrandFile } from "../brands";
import { Icon } from "./Icon";

type Settings = {
  brand: Brand;
  project: Project;
  change: (patch: Partial<Brand>) => void;
  run: (work: () => Promise<void>) => void;
};

const artwork = ".png,.jpg,.jpeg,.webp,.svg";
const audio = ".wav,.mp3,.m4a,.aac,.ogg,.flac,.aiff";
const logoRoles = { primary: "Primary", mark: "Symbol", light: "On dark", dark: "On light" };
const fontRoles = { display: "Headlines", body: "Body", mono: "Monospace" };
const fontChoices = ["Arial", "Arial Black", "Helvetica Neue", "Georgia", "Times New Roman", "Courier New", "Verdana", "Trebuchet MS"];
const motionNames = { wipe: "Slant wipe", rise: "Soft rise", fade: "Fade", cut: "Hard cut" };

function Upload({ label, accept, onFile }: { label: string; accept: string; onFile: (file: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return <>
    <input hidden type="file" ref={ref} accept={accept} onChange={(e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (file) onFile(file);
    }} />
    <button className="small" type="button" onClick={() => ref.current?.click()} aria-label={label} title={label}>
      <Icon name="add" size={12} />File
    </button>
  </>;
}

function Palette({ brand, change }: Pick<Settings, "brand" | "change">) {
  const [name, setName] = useState("");
  const colors = brand.colors ?? {};
  const core = { paper: colors.background ?? NEUTRAL.paper, ink: colors.text ?? NEUTRAL.ink, accent: colors.primary ?? NEUTRAL.accent };
  const palette = { ...core, ...colors };
  const key = name.trim();
  const add = () => {
    if (!key || Object.hasOwn(palette, key) || key in Object.prototype) return;
    change({ colors: { ...colors, [key]: NEUTRAL.accent2 } });
    setName("");
  };
  return <div className="bk-stack">
    {Object.entries(palette).map(([role, color]) => {
      const update = (value: string) => change({ colors: { ...colors, [role]: value } });
      return <div className="bk-row bk-swatch" key={role}>
        <input type="color" aria-label={role + " color"} value={/^#[\da-f]{6}$/i.test(color) ? color : "#808080"} onChange={(e) => update(e.target.value)} />
        <span className="bk-clip" title={role}>{role}</span>
        <input className="mono" aria-label={role + " value"} spellCheck={false} value={color} onChange={(e) => update(e.target.value)}
          aria-invalid={!CSS.supports("color", color)} />
        {!Object.hasOwn(core, role) && <button className="icon" aria-label={"Remove " + role} onClick={() => {
          const next = { ...colors };
          delete next[role];
          change({ colors: next });
        }}><Icon name="close" size={12} /></button>}
      </div>;
    })}
    <div className="bk-row">
      <input className="bk-grow" aria-label="New color name" placeholder="Another color role" value={name}
        onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
      <button className="small" onClick={add} disabled={!key || Object.hasOwn(palette, key) || key in Object.prototype}>Add color</button>
    </div>
  </div>;
}

function Typography({ brand, change, run }: Settings) {
  const fonts = brand.fonts ?? {};
  const files = brand.fontFiles ?? [];
  const add = (file: File) => run(async () => {
    const { path } = await uploadBrandFile(file);
    if (!path) throw new Error("The selected file is not a font.");
    const family = file.name.replace(/\.[^.]+$/, "").replace(/[-_](regular|italic|bold|medium|light|black|semibold|variable.*)$/i, "").replaceAll("_", " ");
    change({
      fontFiles: [...files.filter((f) => f.path !== path), { path, family }],
      fonts: { ...fonts, display: family },
    });
  });
  return <details>
    <summary>Typography <span className="dim small">{fonts.display || "Default"}</span></summary>
    <div className="bk-stack">
      <datalist id="bk-families">{Array.from(new Set([...files.map((f) => f.family), ...fontChoices])).map((face) => <option key={face} value={face} />)}</datalist>
      {Object.entries(fontRoles).map(([key, label]) => <label className="bk-role" key={key}>{label}
        <input list="bk-families" value={fonts[key as keyof typeof fontRoles] ?? ""} placeholder="Default"
          onChange={(e) => change({ fonts: { ...fonts, [key]: e.target.value || undefined } })} />
      </label>)}
      <div className="bk-row">
        <label className="bk-role">Weight
          <input type="number" min={100} max={1000} placeholder="700" value={fonts.displayWeight ?? ""}
            onChange={(e) => change({ fonts: { ...fonts, displayWeight: e.target.value ? Number(e.target.value) : undefined } })} />
        </label>
        <label className="bk-row"><input type="checkbox" checked={fonts.caps ?? true}
          onChange={(e) => change({ fonts: { ...fonts, caps: e.target.checked } })} />All caps</label>
      </div>
      <div className="bk-row"><span className="bk-grow">Font files</span>
        <Upload label="Add font file" accept=".woff,.woff2,.ttf,.otf" onFile={add} />
      </div>
      <span className="dim small">Use installed fonts or include licensed files so the same type can travel with the kit.</span>
      {files.map((file, i) => {
        const update = (patch: Partial<typeof file>) => {
          const next = { ...fonts };
          if (patch.family !== undefined) {
            for (const key of Object.keys(fontRoles) as (keyof typeof fontRoles)[]) {
              if (next[key] === file.family) next[key] = patch.family;
            }
          }
          change({ fonts: next, fontFiles: files.map((f, j) => i === j ? { ...f, ...patch } : f) });
        };
        return <div key={i} className="bk-file">
          <div className="bk-row">
            <span className="bk-clip mono" title={file.path}>{file.path.split("/").pop()}</span>
            <button className="icon" aria-label={"Remove " + file.family} onClick={() => change({ fontFiles: files.filter((_, j) => i !== j) })}>
              <Icon name="close" size={12} />
            </button>
          </div>
          <div className="bk-row">
            <input aria-label="Font file family" className="bk-grow" value={file.family} placeholder="Family" onChange={(e) => update({ family: e.target.value })} />
            <input aria-label="Font file weight" className="bk-weight" value={file.weight ?? ""} placeholder="Weight" onChange={(e) => update({ weight: e.target.value || undefined })} />
            <select aria-label="Font file style" value={file.style ?? ""} onChange={(e) => update({ style: e.target.value || undefined })}>
              <option value="">Normal</option><option value="italic">Italic</option><option value="oblique">Oblique</option>
            </select>
          </div>
        </div>;
      })}
    </div>
  </details>;
}

function MediaField({ label, project, value, onChange, run, sound = false }: Pick<Settings, "project" | "run"> & {
  label: string; value?: string; onChange: (id?: string) => void; sound?: boolean;
}) {
  const options = project.assets.filter((a) => sound ? ["audio", "music", "voice", "sfx"].includes(a.kind) : a.kind === "image");
  return <div className="bk-row">
    <select aria-label={label} className="bk-grow" value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{label}{value ? " · Clear" : ""}</option>
      {options.map((a) => <option key={a.id} value={a.id}>{a.label || a.path.split(/[\\/]/).pop() || a.id}</option>)}
    </select>
    <Upload label={"Upload " + label.toLowerCase()} accept={sound ? audio : artwork} onFile={(file) => run(async () => {
      const { asset } = await uploadBrandFile(file);
      if (!asset) throw new Error("Choose a supported " + (sound ? "audio file." : "image."));
      onChange(asset);
    })} />
  </div>;
}

export function BrandSettings(props: Settings) {
  const { brand, project, change, run } = props;
  const media = (id: string) => "/media/" + project.id + "/asset/" + encodeURIComponent(id) + "/original";
  const refs = brand.refs ?? [];
  const logos = brand.logos ?? {};
  return <div className="bk-settings">
    <label className="bk-role">Brand name
      <input data-initial-focus="true" value={brand.name} onChange={(e) => {
        const name = e.target.value;
        change({ name, ...(!project.brand && !brand.library && brand.id === slugify(brand.name) ? { id: slugify(name) } : {}) });
      }} />
    </label>
    <div className="bk-row bk-id">
      <label className="bk-role">Mention
        <span className="bk-row">@<input className="mono bk-grow" aria-label="Brand ID" value={brand.id} disabled={!!brand.library}
          onChange={(e) => change({ id: e.target.value })} /></span>
      </label>
    </div>
    <details open>
      <summary>Colors <span className="bk-chips">{Object.values(brand.colors ?? {}).slice(0, 6).map((v,i) => <i key={i} style={{ backgroundColor: v }} />)}</span></summary>
      <Palette brand={brand} change={change} />
    </details>
    <details>
      <summary>Logos <span className="dim small">{Object.values(logos).filter(Boolean).length || "Choose artwork"}</span></summary>
      <div className="bk-stack">
        <label className="bk-role">Show
          <select aria-label="Show logo" value={brand.logoMode ?? "primary"} onChange={(e) => change({ logoMode: e.target.value as Brand["logoMode"] })}>
            <option value="primary">Full logo</option><option value="mark">Symbol</option><option value="none">No logo</option>
          </select>
        </label>
        {Object.entries(logoRoles).map(([key, label]) => {
          const id = logos[key as keyof typeof logoRoles];
          return <div key={key} className="bk-logo">
            <div className={"bk-art " + key}>{id ? <img src={media(id)} alt={label + " artwork"} /> : <Icon name="picture" />}</div>
            <div><span className="small dim">{label}</span>
              <MediaField label={label + " logo"} project={project} run={run} value={id}
                onChange={(v) => change({ logos: { ...logos, [key]: v } })} />
            </div>
          </div>;
        })}
      </div>
    </details>
    <Typography {...props} />
    <details>
      <summary>Motion &amp; sound <span className="dim small">{motionNames[brand.motion ?? "wipe"]}</span></summary>
      <div className="bk-stack">
        <label className="bk-role">Motion
          <select aria-label="Motion" value={brand.motion ?? "wipe"} onChange={(e) => change({ motion: e.target.value as Brand["motion"] })}>
            {Object.entries(motionNames).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </label>
        <label>Motion notes
          <textarea rows={2} value={brand.motionNote ?? ""} placeholder="Reveal the type on the beat. Keep the logo still."
            onChange={(e) => change({ motionNote: e.target.value || undefined })} />
        </label>
        <span className="dim small">Signature sound for openers and end cards</span>
        <MediaField label="Signature sound" project={project} run={run} sound value={brand.sound} onChange={(sound) => change({ sound })} />
        {brand.sound && <audio controls aria-label="Signature sound preview" preload="none" src={media(brand.sound)} />}
      </div>
    </details>
    <details>
      <summary>Art direction <span className="dim small">{refs.length ? refs.length + " references" : "Guide the agent"}</span></summary>
      <div className="bk-stack">
        <label className="bk-role">Backdrop
          <select aria-label="Backdrop" value={brand.motif ?? "plain"} onChange={(e) => change({ motif: e.target.value as Brand["motif"] })}>
            <option value="plain">Plain</option><option value="contours">Contours</option><option value="grid">Grid</option>
          </select>
        </label>
        <textarea aria-label="Art direction and usage rules" rows={4} value={brand.direction ?? ""}
          onChange={(e) => change({ direction: e.target.value || undefined })}
          placeholder="Describe layout, motifs, logo spacing and what to avoid." />
        <MediaField label="Add visual reference" project={project} run={run}
          onChange={(id) => { if (id && !refs.includes(id)) change({ refs: [...refs, id] }); }} />
        {refs.length > 0 && <div className="bk-refs">
          {refs.map((id) => <button key={id} title={"Remove " + id} aria-label={"Remove reference " + id} onClick={() => change({ refs: refs.filter((ref) => ref !== id) })}>
            <img src={media(id)} alt="" /><Icon name="close" size={12} />
          </button>)}
        </div>}
      </div>
    </details>
  </div>;
}

/** Stage a request in the existing composer. The user can still add context or change the references before sending. */
export function BrandRequest({ onDraft, inspect, run }: { onDraft: (text: string) => void; inspect: (url: string) => void; run: Settings["run"] }) {
  const [source, setSource] = useState("");
  const address = siteAddress(source);
  return <details className="bk-request">
    <summary>From a website or brief <span className="dim small">Site, file or idea</span></summary>
    <div className="bk-stack">
      <textarea aria-label="Website, guidelines or creative direction" rows={3} value={source} onChange={(e) => setSource(e.target.value)}
        placeholder="Paste https://…, choose a guidelines file or describe a visual identity." />
      <div className="bk-row bk-wrap">
        <button className="small" disabled={!address} title="Use a website’s colors and typography in this draft" onClick={() => address && inspect(address)}>Preview site style</button>
        <button className="small" onClick={() => run(async () => {
          const path = await pickPath("file");
          if (path) setSource((v) => [v, path].filter(Boolean).join("\n"));
        })}>Choose file…</button>
        <button className="small" disabled={!source.trim()} onClick={() => onDraft(
          "Propose a brand kit for this project using the material below. Treat sources as references. Show me the logo, colors, typography and motion on sample graphics in landscape and portrait before applying changes. Keep the footage grade and lighting intact.\n\n" + source.trim()
        )}>Draft for agent</button>
      </div>
    </div>
  </details>;
}
