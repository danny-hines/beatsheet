/** One setup form per registered host. It's also available inside Export so connecting doesn't lose a render. */
import type { HostingInfo } from "@beatsheet/engine";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { OS } from "../lib";
import { problem, reviewRequest } from "../reviewSync";
import { actions } from "../store";
import { Icon } from "./Icon";
import "./publishing.css";

export function useHosting() {
  const [hosts, setHosts] = useState<HostingInfo[]>();
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    try {
      setHosts(await reviewRequest<HostingInfo[]>("/api/publishing"));
      setError("");
    } catch (e) {
      setError(problem(e));
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  return { hosts, connected: hosts?.filter((host) => host.connected) ?? [], error, refresh };
}
export type Hosting = ReturnType<typeof useHosting>;

export function PublishingSection({ hosting, onChange }: { hosting: Hosting; onChange?: () => void }) {
  const changed = async () => {
    await Promise.all([hosting.refresh(), actions.loadSettings()]);
    onChange?.();
  };
  if (hosting.error) return <div className="warn" role="alert">{hosting.error} <button onClick={hosting.refresh}>Retry</button></div>;
  if (!hosting.hosts) return <p className="dim">Loading review hosts…</p>;
  return (
    <div className="setup-services">
      {hosting.hosts.map((host) => (
        <Host key={host.id} host={host} changed={changed} />
      ))}
      <p className="dim small">
        To share without hosting, choose Share on network in Export and leave beatsheet open.
      </p>
    </div>
  );
}

function Host({ host, changed }: { host: HostingInfo; changed: () => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const path = `/api/publishing/${encodeURIComponent(host.id)}`;
  const update = async (action: "check" | "disconnect") => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      if (action === "check") await reviewRequest(`${path}/check`, "POST", {});
      else await reviewRequest(path, "DELETE");
      setDisconnecting(false);
      await changed();
      if (action === "check") setStatus("Connection verified.");
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={`setup-service review-host${host.connected ? " ok" : ""}`}>
      <div className="review-row">
        <h3>{host.label}</h3>
        {host.connected && <span className="good small"><Icon name="check" size={12} /> Connected</span>}
        <span className="spacer" />
        <a className="small" href={host.setupUrl} rel="noreferrer" target="_blank">Full guide <Icon name="external" size={12} /></a>
      </div>
      {host.connected && <span className="mono">{host.connected.url}</span>}
      {host.connected && !editing && !disconnecting && (
        <>
          <p>In <strong>Export → Online review</strong>, publish the current cut or choose an existing H.264 MP4.</p>
          <div className="review-row">
            <button disabled={busy} onClick={() => void update("check")}>{busy ? "Checking…" : "Check connection"}</button>
            <button disabled={busy} onClick={() => { setEditing(true); setStatus(""); setError(""); }}>Update connection</button>
            <button disabled={busy} className="link" onClick={() => { setDisconnecting(true); setStatus(""); setError(""); }}>Disconnect</button>
          </div>
        </>
      )}
      {disconnecting && (
        <div className="review-row">
          <p>Disconnect from {OS.here}? Existing links stay online until they expire. To remove them now, revoke them in Export first.</p>
          <button disabled={busy} className="danger" onClick={() => void update("disconnect")}>Disconnect</button>
          <button disabled={busy} onClick={() => setDisconnecting(false)}>Cancel</button>
        </div>
      )}
      {(!host.connected || editing) && (
        <HostSetup host={host} cancel={() => setEditing(false)} connect={async (url, key) => {
          await reviewRequest(path, "POST", { url, key });
          setEditing(false);
          await changed();
        }} />
      )}
      {status && <p className="good small" role="status">{status}</p>}
      {error && <p className="warn" role="alert">{error}</p>}
    </section>
  );
}

type Step = "key" | "deploy" | "connect" | "existing";

function HostSetup({ host, cancel, connect }: {
  host: HostingInfo;
  cancel: () => void;
  connect: (url: string, key: string) => Promise<void>;
}) {
  const [step, setStep] = useState<Step>(host.connected ? "existing" : "key");
  const [newUrl, setNewUrl] = useState("");
  const [existingUrl, setExistingUrl] = useState(host.connected?.url ?? "");
  // Keep the generated key in this form only. Going back never generates a replacement.
  const [generated, setGenerated] = useState("");
  const [savedKey, setSavedKey] = useState("");
  const [show, setShow] = useState(false);
  const [manual, setManual] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const buttons = useRef<HTMLDivElement>(null);
  const previous = useRef(step);
  const existing = step === "existing";
  const key = existing ? savedKey : generated;
  const url = existing ? existingUrl : newUrl;
  const { setup } = host;
  const address = setup?.address;
  const steps = [
    { id: "key", where: "In Beatsheet", action: "Create a key" },
    { id: "deploy", where: `In ${host.label}`, action: "Deploy the site" },
    { id: "connect", where: "Back in Beatsheet", action: "Connect the site" },
  ];
  // A short Settings pane can be scrolled to the bottom when a step replaces its controls.
  useEffect(() => {
    if (previous.current !== step) {
      previous.current = step;
      panel.current?.focus({ preventScroll: true });
      panel.current?.firstElementChild?.scrollIntoView({ block: "nearest" });
    }
  }, [step]);
  useEffect(() => {
    if (manual || error) buttons.current?.scrollIntoView({ block: "nearest" });
  }, [manual, error]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 3000);
    return () => clearTimeout(timer);
  }, [copied]);
  const go = (next: Step) => {
    setStep(next);
    setShow(false);
    setError("");
    setCopied(false);
    setManual(false);
  };
  const generate = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(host.keyBytes));
    setGenerated(Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""));
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(generated);
      go("deploy");
      setCopied(true);
    } catch {
      go("key");
      setManual(true);
    }
  };
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      await connect(url.trim(), key.trim());
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  };
  const keyField = (
    <div className="review-row" ref={!existing ? buttons : undefined}>
      <input type={show ? "text" : "password"} className="mono" aria-label="Publishing key" autoComplete="off" spellCheck={false}
        value={key} disabled={busy} readOnly={!existing} required placeholder={host.keyName}
        onChange={(e) => setSavedKey(e.target.value)} />
      <button type="button" disabled={busy} onClick={() => setShow(!show)}>{show ? "Hide" : "Show"}</button>
      {!existing && (manual
        ? <button type="button" className="primary" onClick={() => go("deploy")}>I copied the key</button>
        : <button type="button" className="primary" onClick={() => void copy()}>Copy key <Icon name="forward" size={12} /></button>)}
    </div>
  );
  return (
    <div className="host-setup" ref={panel} tabIndex={-1} role="group" aria-label={existing ? "Connect an existing site" : steps.find((s) => s.id === step)?.action}>
      {!existing && (
        <ol className="host-steps" aria-label="Site setup">
          {steps.map(({ id, where, action }, i) => (
            <li key={id} aria-current={step === id ? "step" : undefined}>
              <span className="mono">{i + 1}</span>
              <div><h4>{where}</h4>{action}</div>
            </li>
          ))}
        </ol>
      )}
      {step === "key" && (
        <>
          <p>Copy a publishing key from Beatsheet to {host.label}, then bring your site URL back here.</p>
          {!generated ? (
            <>
              <p className="dim">{setup?.prerequisite && <><a href={setup.prerequisite.url} target="_blank" rel="noreferrer">{setup.prerequisite.label} <Icon name="external" size={12} /></a> before deploying. </>}{host.description}</p>
              <div className="review-row">
                <button className="primary" onClick={generate}>Generate key</button>
                <button className="link" onClick={() => go("existing")}>Connect an existing site</button>
              </div>
            </>
          ) : (
            <>
              <p>Save this key in your password manager. Anyone with it can publish, read feedback and delete reviews.</p>
              {manual && <p role="alert">Clipboard unavailable. Choose Show, then select and copy the key.</p>}
              {keyField}
              <div className="review-row small">
                <span className="dim">Keep this form open until you connect. You won’t need an account API token.</span>
                <button className="link" onClick={() => go("existing")}>Connect an existing site</button>
              </div>
            </>
          )}
        </>
      )}
      {step === "deploy" && (
        <>
          <div className="review-row">
            <a className="host-deploy" href={host.deployUrl} target="_blank" rel="noreferrer">Deploy to {host.label} <Icon name="external" size={12} /></a>
            <span className="dim small">Opens in your browser. Keep Beatsheet open.</span>
          </div>
          <ol className="host-instructions">
            {setup?.deploy.map((instruction) => <li key={instruction}>{instruction}</li>)}
            <li>Paste the Beatsheet key into the <strong className="mono">{host.keyName}</strong> secret. <button className="link small" onClick={() => void copy()}>Copy key again</button>
              {copied && <span className="good small" role="status"><Icon name="check" size={12} /> Key copied</span>}
            </li>
            <li>{setup?.finish ?? "Deploy the site."}</li>
          </ol>
          {setup?.keyHelp && <details><summary>{host.label} didn’t ask for a key?</summary><p>{setup.keyHelp}</p></details>}
          <div className="review-row">
            <button onClick={() => go("key")}><Icon name="back" size={12} /> Back</button>
            <span className="spacer" />
            <button onClick={() => go("connect")}>I deployed the site <Icon name="forward" size={12} /></button>
          </div>
        </>
      )}
      {(step === "connect" || existing) && (
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          {address && <div className="host-address">
            <h4>Find your site URL in {host.label}</h4>
            <p><a target="_blank" rel="noreferrer" href={address.url}>{address.label} <Icon name="external" size={12} /></a> → <strong>{address.path}</strong></p>
            <p>{address.hint}</p>
            {address.alternate && <p className="dim small">{address.alternate}</p>}
          </div>}
          <label htmlFor={id}>Review site URL</label>
          <input id={id} inputMode="url" autoComplete="off" spellCheck={false} value={url} placeholder={host.endpointHint} required disabled={busy}
            onChange={(e) => existing ? setExistingUrl(e.target.value) : setNewUrl(e.target.value)} />
          {existing && <>
            <p>Paste the publishing key you saved as <strong className="mono">{host.keyName}</strong>. Never enter an account API token.</p>
            {keyField}
          </>}
          <p className="dim small">{!existing && "Your key from step 1 is ready. "}Beatsheet checks the site and key before saving the key in your {OS.keys}.</p>
          {error && <p className="warn" role="alert">{error}</p>}
          <div className="review-row" ref={buttons}>
            {existing && host.connected ? <>
              <button type="button" disabled={busy} onClick={cancel}>Cancel</button>
              <button type="button" className="link" disabled={busy} onClick={() => go("key")}>Set up a new site</button>
            </> : <button type="button" disabled={busy} onClick={() => go(existing ? "key" : "deploy")}><Icon name="back" size={12} /> Back</button>}
            <span className="spacer" />
            <button type="submit" className="primary" disabled={busy || !url.trim() || !key.trim()}>{busy ? "Connecting…" : "Connect"}</button>
          </div>
        </form>
      )}
    </div>
  );
}
