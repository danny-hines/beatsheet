import { afterEach, describe, expect, it, vi } from "vitest";

const setup = { settings: { checks: {}, services: {} }, services: [], capabilities: [] };
const agents = [{ id: "codex", label: "Codex", installed: false, signInCommand: "codex login" }];

async function studio() {
  vi.resetModules();
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", request);
  const { actions, getState } = await import("../src/store.ts");
  return { actions, getState, request };
}

afterEach(() => vi.unstubAllGlobals());

describe("first launch", () => {
  it("reports missing and malformed settings, then retries without skipping setup", async () => {
    const { actions, getState, request } = await studio();
    request.mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response("Invalid JSON"))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ ...setup, settings: { checks: {}, setupDone: "false" } }))
      .mockResolvedValueOnce(Response.json(setup));
    for (let i = 0; i < 5; i++) {
      await actions.loadSettings();
      expect(getState().setup).toBeUndefined();
      expect(getState().settingsError).toBeTruthy();
    }
    await actions.loadSettings();
    expect(getState().settingsError).toBeUndefined();
    expect(getState().setup).toEqual(setup);
    expect(getState().setup?.settings.setupDone).toBeFalsy();
  });

  it("keeps completed setup across stale responses and failed refreshes", async () => {
    const { actions, getState, request } = await studio();
    const slow = Promise.withResolvers<Response>();
    const complete = { ...setup, settings: { ...setup.settings, setupDone: true } };
    request.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(Response.json(complete)).mockRejectedValueOnce(new Error("Offline"));
    const earlier = actions.loadSettings();
    await actions.loadSettings();
    slow.resolve(Response.json(setup));
    await earlier;
    expect(getState().setup).toEqual(complete);
    await actions.loadSettings();
    expect(getState().settingsError).toBeTruthy();
    expect(getState().setup).toEqual(complete);
  });

  it("recovers agent discovery from a failed quick check or a manual retry", async () => {
    const { actions, getState, request } = await studio();
    request.mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json(agents));
    await actions.loadAgentList();
    expect(getState().agentListError).toBeTruthy();
    expect(getState().agentList).toBeUndefined();
    await actions.loadAgentList();
    expect(getState().agentListError).toBeUndefined();
    expect(getState().agentList).toEqual(agents);
  });

  it("keeps usable agent cards if the later model lookup fails", async () => {
    const { actions, getState, request } = await studio();
    request.mockResolvedValueOnce(Response.json(agents)).mockResolvedValueOnce(new Response(null, { status: 500 }));
    await actions.loadAgentList();
    expect(getState().agentList).toEqual(agents);
    expect(getState().agentListError).toBeTruthy();
  });
});
