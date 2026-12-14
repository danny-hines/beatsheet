/** Publishing providers own the network protocol. The studio and the local review history work the same for each. */
import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { cloudflare } from "./cloudflare.ts";
import { deleteSecret, getSecret, readSettings, setSecret, updateSettings } from "./settings.ts";

export type HostingInfo = {
  id: string;
  label: string;
  description: string;
  deployUrl: string;
  setupUrl: string;
  /** Optional dashboard instructions for the Studio's key → deploy → connect flow. */
  setup?: {
    prerequisite?: { label: string; url: string };
    deploy: string[];
    finish: string;
    keyHelp?: string;
    address: { label: string; url: string; path: string; hint: string; alternate?: string };
  };
  endpointHint: string;
  keyName: string;
  keyBytes: number;
  connected?: { url: string; addedAt: string };
};

export type Publication = { revision: string; number: number; expiresAt: string };
export type Feedback = {
  id: string;
  revision: string;
  t: number;
  by: string;
  text: string;
  createdAt: string;
  approved?: boolean;
};
export type Upload = {
  id: string;
  revision: string;
  number: number;
  previous?: string;
  title: string;
  days: number;
  comments: boolean;
  size: number;
  file: FileHandle;
  progress: (fraction: number) => void;
  /** Check the file and persist recovery information just before making this revision visible. */
  beforeCommit: () => Promise<void>;
};

export type ReviewHost = {
  check(): Promise<void>;
  publish(upload: Upload): Promise<Publication>;
  /** Optional cursor for polling an append-only inbox. A closed link can still supply late feedback. */
  read(id: string, cursor?: string): Promise<(Publication & { notes: Feedback[]; cursor?: string; closed?: boolean }) | "unchanged" | undefined>;
  remove(id: string): Promise<void>;
};
export type HostingProvider = Omit<HostingInfo, "connected"> & {
  endpoint(input: string): string;
  reviewUrl(url: string, id: string): string;
  client(url: string, key: string): ReviewHost;
};

/** Register a provider here. No hosting credentials are shared with generation services. */
export const HOSTING_PROVIDERS: HostingProvider[] = [cloudflare];

export function hostingProvider(id: string): HostingProvider {
  const provider = HOSTING_PROVIDERS.find((p) => p.id === id);
  if (!provider) throw new Error("Unknown publishing provider.");
  return provider;
}

export function listHosting(): HostingInfo[] {
  const { publishing } = readSettings();
  return HOSTING_PROVIDERS.map(({ endpoint, client, reviewUrl, ...info }) => ({ ...info, connected: publishing?.[info.id] }));
}

// Binding the credential to the exact origin also prevents an edited settings file from redirecting a stored key.
const account = (id: string, url: string) => `publishing-${id}-${createHash("sha256").update(url).digest("hex").slice(0, 32)}`;

export async function connectHosting(id: string, input: string, secret: string) {
  const provider = hostingProvider(id);
  const url = provider.endpoint(input);
  const key = secret.trim();
  if (key.length !== provider.keyBytes * 2 || !/^[0-9a-f]+$/.test(key))
    throw new Error(`Enter the ${provider.keyBytes * 2}-character publishing key from setup.`);
  await provider.client(url, key).check();
  const previous = readSettings().publishing?.[id];
  await setSecret(account(id, url), key);
  updateSettings((s) => {
    (s.publishing ??= {})[id] = { url, addedAt: new Date().toISOString() };
  });
  if (previous && previous.url !== url) await deleteSecret(account(id, previous.url));
}

export async function connectedHost(id: string, expected?: string): Promise<ReviewHost> {
  const provider = hostingProvider(id);
  const saved = readSettings().publishing?.[id];
  if (!saved || (expected !== undefined && expected !== saved.url)) throw new Error(`Reconnect ${expected ?? provider.label} in Settings → Publishing.`);
  const url = provider.endpoint(saved.url);
  const key = await getSecret(account(id, url));
  if (!key) throw new Error(`Reconnect ${provider.label} in Settings → Publishing to restore its key.`);
  return provider.client(url, key);
}

export async function disconnectHosting(id: string) {
  hostingProvider(id);
  const saved = readSettings().publishing?.[id];
  if (!saved) return;
  await deleteSecret(account(id, saved.url));
  updateSettings((s) => { if (s.publishing?.[id]?.url === saved.url) delete s.publishing[id]; });
}
