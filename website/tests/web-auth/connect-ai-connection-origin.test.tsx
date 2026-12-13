import { render, screen } from "@testing-library/react";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ host: "app.saker.fit", firstParty: vi.fn(), connection: vi.fn(), me: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: state.host }) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error("REDIRECT " + url); }, notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("@/lib/connect-ai/first-party", () => ({ firstParty: state.firstParty }));
vi.mock("@/lib/connect-ai/runtime", () => ({
  getRuntime: () => ({ config: { origin: "https://saker.fit", connectionOrigin: "https://app.saker.fit", clients: [{ id: "chatgpt", name: "ChatGPT" }] }, store: { connection: state.connection } }),
  apiOptions: () => ({}),
}));
vi.mock("@saker/api-client", async (importOriginal) => ({ ...(await importOriginal<typeof import("@saker/api-client")>()), SakerClient: class { me = state.me; } }));
vi.mock("server-only", () => ({}));
import ConnectPage from "@/app/connect-ai/page";
import ConnectAI from "@/app/connect-ai/connect-ai";
import ReviewPage from "@/app/connect-ai/review/[id]/page";
beforeEach(() => { vi.clearAllMocks(); state.host = "app.saker.fit"; vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ connections: [] }))); });
afterEach(() => vi.unstubAllGlobals());
it("sends /connect-ai to Settings → AI & connections on the connection origin", async () => {
  await expect(ConnectPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("REDIRECT https://app.saker.fit/settings#ai-connections");
  expect(state.firstParty).not.toHaveBeenCalled();
});
it("renders the Settings connection panel with the unchanged public MCP address on the connection host", async () => {
  const { loadConnectAiPanelProps } = await import("@/lib/connect-ai/settings-panel");
  const props = loadConnectAiPanelProps("app.saker.fit", {});
  expect(props).toMatchObject({ enabled: true, endpoint: "https://saker.fit/mcp", onConnectionHost: true });
  expect(loadConnectAiPanelProps("saker.fit", {})).toMatchObject({
    onConnectionHost: false,
    manageHref: "https://app.saker.fit/settings#ai-connections",
  });
  render(<ConnectAI embedded enabled targets={props.targets} endpoint={props.endpoint} />);
  expect(screen.getByText("https://saker.fit/mcp")).toBeInTheDocument();
});
it("canonicalizes UI and private review links to app without transferring an old host session", async () => {
  state.host = "saker.fit";
  await expect(ConnectPage({ searchParams: Promise.resolve({ status: "connected", client: "chatgpt" }) })).rejects.toThrow("REDIRECT https://app.saker.fit/settings?status=connected&client=chatgpt#ai-connections");
  const id = "c24c3475-e53e-4f88-8408-63ab33a0ef97";
  await expect(ReviewPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ connection: id }) })).rejects.toThrow(`REDIRECT https://app.saker.fit/connect-ai/review/${id}?connection=${id}`);
  expect(state.firstParty).not.toHaveBeenCalled(); expect(state.connection).not.toHaveBeenCalled();
});
