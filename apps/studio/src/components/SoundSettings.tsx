/**
 * Settings → Sounds: beatsheet's built-in 327-sound CC0 studio SFX kit & ambient beds, plus any local SFX folders
 * on this computer (foley packs, Epidemic/Boom/Artlist libraries, personal recordings) that agents and the Studio
 * sound browser can search, audition, and import on demand.
 */
import type { SoundFolderStatus } from "@beatsheet/engine";
import type { SfxCategoryInfo } from "@beatsheet/schema";
import { useEffect, useState } from "react";
import { OS, pickPath } from "../lib";
import { actions } from "../store";
import { Icon } from "./Icon";

export type SoundSettingsInfo = {
  folders: SoundFolderStatus[];
  builtinCount: number;
  categories: SfxCategoryInfo[];
  workspaceDir: string;
};

let known: SoundSettingsInfo | undefined;
const watching = new Set<(info: SoundSettingsInfo) => void>();
const tell = (info: SoundSettingsInfo) => {
  known = info;
  for (const set of watching) set(info);
};

export async function refreshSoundSettings(): Promise<SoundSettingsInfo | undefined> {
  const res = await fetch("/api/settings/sounds").catch(() => undefined);
  if (!res?.ok) return undefined;
  const info = (await res.json()) as SoundSettingsInfo;
  tell(info);
  return info;
}

function useSoundInfo(): SoundSettingsInfo | undefined {
  const [info, setInfo] = useState(known);
  useEffect(() => {
    watching.add(setInfo);
    void refreshSoundSettings();
    return () => void watching.delete(setInfo);
  }, []);
  return info;
}

/** A compact line for the Settings nav showing built-in + indexed local sound counts. */
export function useSoundSummary(): string {
  const info = useSoundInfo();
  if (!info) return "";
  const local = info.folders.reduce((n, f) => n + (f.exists ? f.count : 0), 0);
  return local > 0 ? `${info.builtinCount} built-in · ${local.toLocaleString()} local` : `${info.builtinCount} built-in`;
}

export function SoundSection() {
  const info = useSoundInfo();
  const [manual, setManual] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!info) return <p className="dim small">Loading…</p>;

  const localTotal = info.folders.reduce((n, f) => n + (f.exists ? f.count : 0), 0);

  const addPath = async (folderPath: string) => {
    if (!folderPath.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/settings/sounds/folders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: folderPath.trim() }),
      });
      const data = (await res.json()) as SoundSettingsInfo & { error?: string };
      if (!res.ok) setError(data.error ?? "Couldn't add that folder");
      else {
        tell(data);
        setManual("");
      }
    } finally {
      setBusy(false);
    }
  };

  const pickAndAdd = async () => {
    const picked = await pickPath("folder");
    if (picked) await addPath(picked);
  };

  const remove = async (id: string) => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/settings/sounds/folders/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (res.ok) tell((await res.json()) as SoundSettingsInfo);
    } finally {
      setBusy(false);
    }
  };

  const rescan = async () => {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/settings/sounds/refresh", { method: "POST" });
      if (res.ok) tell((await res.json()) as SoundSettingsInfo);
    } finally {
      setBusy(false);
    }
  };

  const openBrowser = () => {
    actions.setSettingsOpen(false);
    actions.setSoundsOpen(true);
  };

  return (
    <div className="make-settings sound-settings">
      <section className="sound-builtin-card">
        <div className="sound-card-head">
          <div>
            <h4>Built-in CC0 studio kit</h4>
            <p className="dim small">
              {info.builtinCount} lossless 48 kHz sounds across {info.categories.length} categories — whooshes, cinematic hits, foley, props, keyboard, UI, stings and 7 seamless ambient beds. Free for
              commercial use, zero attribution required.
            </p>
          </div>
          <button className="primary" onClick={openBrowser}>
            <Icon name="music" size={13} /> Browse &amp; audition
          </button>
        </div>
      </section>

      <section>
        <div className="sound-folders-head">
          <div>
            <h4>Local SFX folders</h4>
            <p className="dim small">
              Point beatsheet at your own sound effects folders on {OS.here}. Files stay where they are — agents search them by folder &amp; filename with <code>search_sfx</code> and copy only what a cut
              uses.
            </p>
          </div>
          <div className="sound-folders-actions">
            <button onClick={() => void pickAndAdd()} disabled={busy} className="primary">
              <Icon name="folder" size={13} /> Add folder…
            </button>
            {info.folders.length > 0 && (
              <button onClick={() => void rescan()} disabled={busy} title="Rescan local SFX folders">
                <Icon name="sync" size={13} /> Refresh
              </button>
            )}
          </div>
        </div>

        {error && <p className="warn small">{error}</p>}

        {info.folders.length > 0 ? (
          <div className="sound-folder-list">
            {info.folders.map((f) => (
              <div key={f.id} className={`sound-folder-row ${f.exists ? "" : "missing"}`}>
                <Icon name="folder" size={15} className="dim" />
                <div className="sound-folder-info">
                  <div className="sound-folder-title">
                    <strong>{f.label}</strong>
                    {f.workspace && <span className="tag">workspace</span>}
                    <span className={f.exists ? "dim small" : "warn small"}>
                      {f.exists ? `${f.count.toLocaleString()} sound${f.count === 1 ? "" : "s"}` : "Folder missing"}
                    </span>
                  </div>
                  <div className="mono dim small sound-folder-path" title={f.path}>
                    {f.path}
                  </div>
                </div>
                {!f.workspace && (
                  <button className="icon" onClick={() => void remove(f.id)} disabled={busy} title="Remove folder" aria-label={`Remove ${f.label}`}>
                    <Icon name="close" size={12} />
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="dim small sound-folder-empty">
            No local SFX folders added yet. You can also drop shared audio files into <code className="mono">{info.workspaceDir}</code> and beatsheet will index them automatically.
          </p>
        )}

        <form
          className="sound-manual-form"
          onSubmit={(e) => {
            e.preventDefault();
            void addPath(manual);
          }}
        >
          <input
            type="text"
            value={manual}
            onChange={(e) => setManual(e.target.value)}
            placeholder="Or paste a folder path (e.g. ~/Audio/SFX)…"
            disabled={busy}
          />
          <button type="submit" disabled={busy || !manual.trim()}>
            Add path
          </button>
        </form>

        {localTotal > 0 && (
          <p className="dim small">
            {localTotal.toLocaleString()} local audio file{localTotal === 1 ? "" : "s"} indexed across {info.folders.filter((f) => f.exists).length} folder
            {info.folders.filter((f) => f.exists).length === 1 ? "" : "s"}.
          </p>
        )}
      </section>
    </div>
  );
}
