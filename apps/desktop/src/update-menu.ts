/** Where an update has got to, and what the menu says about it. Kept apart from updates.ts so it runs without Electron. */
export type UpdateState =
  | { kind: "off" }
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "current" }
  | { kind: "fetching"; version: string; percent: number }
  | { kind: "ready"; version: string }
  | { kind: "failed"; why: string };

/** What the menu item says, and whether it can be chosen, for where an update has got to. */
export function updateMenu(state: UpdateState): { label: string; enabled: boolean } | undefined {
  switch (state.kind) {
    case "off":
      return undefined;
    case "checking":
      return { label: "Checking for Updates…", enabled: false };
    case "fetching":
      return { label: `Downloading beatsheet ${state.version}… ${Math.round(state.percent)}%`, enabled: false };
    case "ready":
      return { label: `Restart to Update to ${state.version}…`, enabled: true };
    default:
      return { label: "Check for Updates…", enabled: true };
  }
}

/** Whether a version is a beta: one made before its release, such as 0.3.0-beta.1. */
export const isBeta = (version: string): boolean => /^\d+\.\d+\.\d+-/.test(version);

/**
 * Whether this app takes beta versions as well as released ones: what the person chose, or, when they haven't said,
 * whether what they installed is a beta.
 */
export const followsBeta = (choice: boolean | undefined, version: string): boolean => choice ?? isBeta(version);

/** The menu's tick for beta versions, in an app that looks for updates. It can't be changed while one is on its way. */
export function betaMenu(state: UpdateState, beta: boolean): { label: string; type: "checkbox"; checked: boolean; enabled: boolean } | undefined {
  if (state.kind === "off") return undefined;
  return { label: "Get Beta Versions", type: "checkbox", checked: beta, enabled: state.kind !== "checking" && state.kind !== "fetching" };
}
