import { render, screen, fireEvent, waitFor, act, within } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const auth=vi.hoisted(()=>({callback:undefined as undefined|((event:string,session:{user:{id:string}}|null)=>void),unsubscribe:vi.fn()}));
vi.mock("@/lib/supabase/env",()=>({hasSupabaseBrowserEnv:()=>true}));
vi.mock("@/lib/supabase/browser",()=>({createSupabaseBrowserClient:()=>({auth:{onAuthStateChange:(callback:typeof auth.callback)=>{auth.callback=callback;return {data:{subscription:{unsubscribe:auth.unsubscribe}}};}}})}));
import ConnectAI, { type LinkTarget } from "@/app/connect-ai/connect-ai";
import Review, { androidAppIntent } from "@/app/connect-ai/review/[id]/review";
import type { PlanPreview } from "@saker/api-client";
const READS = ["profile:read", "weight:read", "nutrition:read", "workouts:read", "planner:read", "recovery:read"];
const dcr: LinkTarget[] = [
  { id: "pending:chatgpt", family: "chatgpt", name: "ChatGPT", hosts: ["chatgpt.com", "chat.openai.com"], registered: false },
  { id: "pending:claude", family: "claude", name: "Claude", hosts: ["claude.ai", "claude.com"], registered: false },
  { id: "pending:local", family: "local", name: "Desktop or CLI MCP client", hosts: ["localhost", "127.0.0.1", "[::1]"], registered: false },
];
const chatgptClient: LinkTarget = { id: "chatgpt", family: "chatgpt", name: "ChatGPT", hosts: [], registered: true };
const inspector: LinkTarget = { id: "inspector", family: "local", name: "MCP Inspector", hosts: [], registered: true };
const id = "c24c3475-e53e-4f88-8408-63ab33a0ef97";
const list = (connections: unknown[], extra: Record<string, unknown> = {}) => Response.json({ connections, available_permissions: [...READS, "planner:write"], ...extra });
beforeEach(()=>{auth.callback=undefined;auth.unsubscribe.mockClear();});
afterEach(() => vi.unstubAllGlobals());
describe("Connect AI onboarding, consent and approval UI", () => {
  it.each([["linked", "Access linked"], ["verified", "Read verified"]])("shows truthful connection status %s and requires disconnect before replacing its consent", async (status, label) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(list([{ id, name: "ChatGPT", client_id: "chatgpt", family: "chatgpt", status, permissions: ["profile:read"], created_at: "2026-10-04" }])));
    render(<ConnectAI enabled targets={[chatgptClient]} endpoint="https://saker.fit/mcp" />);
    await screen.findByText(label);
    expect(screen.getByRole("button", { name: "Disconnect the existing link first" })).toBeDisabled();
    expect(screen.getByText(/Your Saker login and your AI connection login are separate/)).toBeInTheDocument();
    expect(screen.getByText(/free Saker API may need about a minute to wake/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "privacy policy" })).toHaveAttribute("href", "/privacy-policy");
  });
  it("tracks Signed in → Saker linked → Assistant added → Test read passed for the selected assistant", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(list([]))
      .mockResolvedValueOnce(list([{ id, name: "ChatGPT", family: "chatgpt", status: "waiting", pending_until: new Date(Date.now() + 600000).toISOString(), permissions: READS, created_at: "2026-11-06" }]))
      .mockResolvedValueOnce(list([{ id, name: "ChatGPT", client_id: "dyn-1", host: "chatgpt.com", family: "chatgpt", status: "linked", permissions: READS, created_at: "2026-11-06" }]))
      .mockResolvedValueOnce(list([{ id, name: "ChatGPT", client_id: "dyn-1", host: "chatgpt.com", family: "chatgpt", status: "verified", verified_at: "2026-11-06T10:00:00Z", permissions: READS, created_at: "2026-11-06" }]));
    vi.stubGlobal("fetch", fetch);
    render(<ConnectAI enabled targets={dcr} endpoint="https://saker.fit/mcp" />);
    const progress = screen.getByRole("list", { name: "Setup progress" });
    const done = () => within(progress).getAllByText(/\(done\)/).length;
    await waitFor(() => expect(done()).toBe(1));
    const check = screen.getByRole("button", { name: "Check connection status" });
    fireEvent.click(check);
    await screen.findByText("Waiting for assistant");
    expect(done()).toBe(2);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Disconnect the existing link first" })).toBeDisabled();
    fireEvent.click(check);
    await screen.findByText("chatgpt.com");
    expect(done()).toBe(3);
    // A claimed dynamic client does not block linking a fresh setup of the same assistant.
    expect(screen.getByRole("button", { name: "Connect ChatGPT" })).toBeEnabled();
    fireEvent.click(check);
    await screen.findByText("Read verified");
    expect(done()).toBe(4);
    fireEvent.click(screen.getByRole("radio", { name: /^Claude/ }));
    expect(done()).toBe(1);
  });
  it("gives each assistant its own paste-the-URL steps and copy buttons", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(list([])));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<ConnectAI enabled targets={dcr} endpoint="https://saker.fit/mcp" />);
    await screen.findByText("No active AI connections.");
    expect(screen.getByText(/Leave the client ID and secret empty; ChatGPT registers itself/)).toBeInTheDocument();
    expect(screen.queryByText(/OAuth client ID for/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy URL" }));
    expect(writeText).toHaveBeenLastCalledWith("https://saker.fit/mcp");
    fireEvent.click(screen.getByRole("radio", { name: /^Claude/ }));
    expect(screen.getByText(/Choose Add custom connector, name it Saker/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect Claude" })).toBeInTheDocument();
    expect(screen.getByText(/Only a client registered for claude.ai or claude.com can/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /Other MCP client/ }));
    fireEvent.click(screen.getByRole("button", { name: "Copy command" }));
    expect(writeText).toHaveBeenLastCalledWith("claude mcp add --transport http saker https://saker.fit/mcp");
    await screen.findByRole("button", { name: "Copied" });
  });
  it("keeps access read-only by default and surfaces provider setup status", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(<ConnectAI enabled={false} targets={[]} endpoint="https://saker.fit/mcp" />);
    expect(screen.getByText(/Secure account linking is not available yet/)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Connect ChatGPT" })).not.toBeInTheDocument();
  });
  it.each([
    ["inspector", "inspector", "MCP Inspector"],
    ["unregistered", "chatgpt", "ChatGPT"],
  ])("keeps the linked pre-registered client selected and only copies a configured ID (%s)", async (initialClientId, expectedId, name) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(list([])));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<ConnectAI enabled targets={[chatgptClient, inspector]}
      endpoint="https://saker.fit/mcp" status="connected" initialClientId={initialClientId} />);
    await screen.findByText("No active AI connections.");
    expect(screen.getByText("OAuth client ID for " + name)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Copy client ID" }));
    expect(writeText).toHaveBeenCalledWith(expectedId);
    await screen.findByRole("button", { name: "Copied" });
  });
  it("offers dynamic setup first and pre-registered clients as an alternative", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(list([])));
    render(<ConnectAI enabled targets={[...dcr, chatgptClient]} endpoint="https://saker.fit/mcp" status="connected" initialClientId="pending:chatgpt" />);
    expect(screen.getByText(/Now add Saker in your assistant within 30 minutes/)).toBeInTheDocument();
    const method = await screen.findByRole("combobox", { name: "Connection method" });
    expect(method).toHaveValue("pending:chatgpt");
    fireEvent.change(method, { target: { value: "chatgpt" } });
    expect(screen.getByText("OAuth client ID for ChatGPT")).toBeInTheDocument();
  });
  it("requires sign-in rather than claiming a connection exists", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 401 })));
    render(<ConnectAI enabled targets={dcr} endpoint="https://saker.fit/mcp" />);
    const link = await screen.findByRole("link", { name: "Sign in to Saker" });
    expect(link).toHaveAttribute("href", "/login?next=%2Fconnect-ai");
  });
  it("shows a waking-up state with retry instead of claiming the list is empty", async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new Error("PRIVATE upstream details"))
      .mockResolvedValueOnce(list([{ id, name: "Other AI", family: "local", status: "linked", permissions: ["planner:read"], created_at: "2026-10-04" }]));
    vi.stubGlobal("fetch", fetch);
    render(<ConnectAI enabled targets={dcr} endpoint="https://saker.fit/mcp" status="link_expired" />);
    const retry = await screen.findByRole("button", { name: "Retry connections" });
    expect(screen.getByText(/Saker is waking up/)).toBeInTheDocument();
    expect(screen.getByText(/finish sign-in within 10 minutes/)).toBeInTheDocument();
    expect(screen.queryByText("No active AI connections.")).not.toBeInTheDocument();
    expect(screen.queryByText(/PRIVATE/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect ChatGPT" })).toBeDisabled();
    fireEvent.click(retry);
    await screen.findByRole("button", { name: "Disconnect" });
    expect(screen.queryByRole("button", { name: "Retry connections" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Connect ChatGPT" })).toBeEnabled();
    expect(fetch.mock.calls.every(([path, init]) => path === "/api/connect-ai" && !init.method)).toBe(true);
  });
  it("submits only selected consent: reads by default, each write needs its own checkbox", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(list([], { available_permissions: [...READS, "health:read", "planner:write", "weight:write"] }))
      .mockResolvedValue(Response.json({ error: "Provider not configured" }, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    render(<ConnectAI enabled targets={dcr} endpoint="https://saker.fit/mcp" />);
    const connect = screen.getByRole("button", { name: "Connect ChatGPT" });
    await waitFor(() => expect(connect).toBeEnabled());
    expect(screen.getByRole("checkbox", { name: /Device health/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Propose plan and program changes/ })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Propose weight changes/ })).not.toBeChecked();
    expect(screen.queryByRole("checkbox", { name: /Propose nutrition changes/ })).not.toBeInTheDocument();
    expect(screen.getByText(/nothing is written until you approve it on a Saker review page/)).toBeInTheDocument();
    fireEvent.click(connect);
    await screen.findByText("Provider not configured");
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ action: "connect", clientId: "pending:chatgpt", permissions: [...READS, "health:read"] });
    fireEvent.click(screen.getByRole("checkbox", { name: /Device health/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Propose weight changes/ }));
    fireEvent.click(connect);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ action: "connect", clientId: "pending:chatgpt", permissions: [...READS, "weight:write"] });
  });
  it("repairs a broken binding by disconnecting, then relinking with the same consent", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    const fetch = vi.fn()
      .mockResolvedValueOnce(list([{ id, name: "Claude", family: "claude", status: "repair_required", permissions: [...READS, "planner:write"], created_at: "2026-10-04" }]))
      .mockResolvedValueOnce(Response.json({ revoked: true }))
      .mockResolvedValueOnce(Response.json({ url: "https://identity.example/authorize" }));
    vi.stubGlobal("fetch", fetch);
    render(<ConnectAI enabled targets={dcr} endpoint="https://saker.fit/mcp" />);
    expect(await screen.findByText("Needs repair")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Repair" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://identity.example/authorize"));
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ action: "disconnect", id });
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ action: "connect", clientId: "pending:claude", permissions: [...READS, "planner:write"] });
  });
  it("disconnect waits for a successful server revocation before showing success", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(list([{ id, name: "ChatGPT", permissions: ["planner:read"], created_at: "2026-09-01" }]))
      .mockResolvedValueOnce(Response.json({ revoked: true }))
      .mockResolvedValueOnce(list([]));
    vi.stubGlobal("fetch", fetch);
    render(<ConnectAI enabled targets={dcr} endpoint="https://saker.fit/mcp" />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    await screen.findByText("Disconnected. Further reads and changes are blocked.");
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ action: "disconnect", id });
    await screen.findByText("No active AI connections.");
  });
  it("review renders before/after and approves exactly the saved preview, never replacement actions", async () => {
    const p: PlanPreview = {
      status: "preview",
      preview_id: id,
      expires_at: "2026-10-01T12:00:00Z",
      actions: [{ action: "remove", id: "01996600-0000-7000-8000-000000000004", expected_version: 2 }],
      before: [{
        id: "01996600-0000-7000-8000-000000000004", version: 2, name: "Intervals", workout_type: "running",
        scheduled_date: "2026-10-01", day_of_week: null, program_id: null, duration_minutes: 30, notes: null,
        target_distance_m: 5000, target_pace_sec_per_km: null, target_hr_zone: null, completed: false, current: true, exercises: [],
      }],
      after: [null],
    };
    const fetch = vi.fn().mockResolvedValue(Response.json({ approved: true }));
    vi.stubGlobal("fetch", fetch);
    render(<Review preview={p} connectionId="another-connection" assistant="ChatGPT" />);
    expect(screen.getByText("This workout will be removed from your plan.")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Approve these changes" }));
    await screen.findByText("Approved and saved");
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ action: "approve", connectionId: "another-connection", previewId: p.preview_id });
    expect(screen.getByText(/These changes are now in your Saker account/)).toBeInTheDocument();
    expect(screen.getByText(/You can tell ChatGPT they were saved/)).toBeInTheDocument();
  });
  it("review renders each changeset change with its domain, command and before/after, and approves the same preview", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ approved: true }));
    vi.stubGlobal("fetch", fetch);
    render(<Review assistant="Claude (claude.ai)" connectionId="conn" preview={{
      kind: "changeset", status: "preview", preview_id: id, expires_at: "2026-11-06T12:00:00Z", summary: "Fix Tuesday's log",
      changes: [
        { index: 0, domain: "weight", command: "update_entry", entity_type: "weight_entry", entity_id: "w1", expected_version: 3, before: { weight_kg: 81.2, source: "manual" }, after: { weight_kg: 80.2, source: "manual" } },
        { index: 1, domain: "water", command: "delete_entry", entity_type: "water_entry", entity_id: "h1", expected_version: 1, before: { volume_ml: 500 }, after: null },
      ],
    }} />);
    expect(screen.getByRole("heading", { name: "Review proposed changes" })).toBeInTheDocument();
    expect(screen.getByText("Fix Tuesday's log")).toBeInTheDocument();
    expect(screen.getByText("Weight")).toBeInTheDocument();
    expect(screen.getByText("Water")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /1\. Update entry/ })).toBeInTheDocument();
    expect(screen.getByText("81.2")).toBeInTheDocument();
    expect(screen.getByText("80.2")).toBeInTheDocument();
    expect(screen.getAllByText("changed")).toHaveLength(1);
    expect(screen.getByText("This record will be deleted.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve these changes" }));
    await screen.findByText("Approved and saved");
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ action: "approve", connectionId: "conn", previewId: id });
  });
  it("offers Android visitors a package-pinned way into the Saker app that falls back to this page", async () => {
    const href = "https://saker.fit/connect-ai/review/" + id + "?connection=c24c3475-e53e-4f88-8408-63ab33a0ef97";
    expect(androidAppIntent(href)).toBe(
      "intent://saker.fit/connect-ai/review/" + id + "?connection=c24c3475-e53e-4f88-8408-63ab33a0ef97" +
      "#Intent;scheme=https;package=com.sakerpro.saker_pro;S.browser_fallback_url=" + encodeURIComponent(href) + ";end",
    );
    const preview = { kind: "changeset" as const, status: "preview" as const, preview_id: id, expires_at: "2026-11-06T12:00:00Z", summary: null,
      changes: [{ index: 0, domain: "water" as const, command: "delete_entry", entity_type: "water_entry", entity_id: "h1", expected_version: 1, before: { volume_ml: 500 }, after: null }] };
    const agent = vi.spyOn(navigator, "userAgent", "get");
    agent.mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    const desktop = render(<Review assistant="ChatGPT" connectionId="conn" preview={preview} />);
    expect(screen.queryByRole("link", { name: "Open in the Saker app" })).toBeNull();
    desktop.unmount();
    agent.mockReturnValue("Mozilla/5.0 (Linux; Android 15; Pixel 9)");
    render(<Review assistant="ChatGPT" connectionId="conn" preview={preview} />);
    const link = await screen.findByRole("link", { name: "Open in the Saker app" });
    expect(link.getAttribute("href")).toMatch(/^intent:\/\/saker\.fit\/.*package=com\.sakerpro\.saker_pro;/);
    agent.mockRestore();
  });
  it("shows required one-time Saker proof without calling it an outage and keeps disconnect available",async()=>{
    const fetch=vi.fn().mockResolvedValue(list([{id:"existing",name:"Existing AI",client_id:"chatgpt",permissions:["profile:read"],created_at:"2026-10-05"}],{owner:"owner-A",email_ownership:{verified:false,enforcement_required:true}}));
    vi.stubGlobal("fetch",fetch);render(<ConnectAI enabled targets={dcr} endpoint="https://saker.fit/mcp"/>);
    expect(await screen.findByRole("link",{name:"Verify your Saker email"})).toHaveAttribute("href","/auth/verify-email");
    expect(screen.getByRole("button",{name:"Disconnect"})).toBeEnabled();
    for(const box of screen.getAllByRole("checkbox"))expect(box).toBeDisabled();
    expect(screen.queryByRole("button",{name:"Retry connections"})).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("rejects a stale account response and resets consent and assistant selection on a real owner transition",async()=>{
    let finishOld!:(value:Response)=>void;
    const fetch=vi.fn().mockResolvedValueOnce(list([{id:"old",name:"Old owner's AI",client_id:"inspector",status:"linked",permissions:["profile:read"],created_at:"2026-10-05"}],{owner:"owner-A"}))
      .mockImplementationOnce(()=>new Promise<Response>(resolve=>{finishOld=resolve;}))
      .mockResolvedValueOnce(list([],{owner:"owner-B"}));
    vi.stubGlobal("fetch",fetch);render(<ConnectAI enabled targets={dcr} endpoint="https://saker.fit/mcp"/>);
    await screen.findByText("Old owner's AI");
    fireEvent.click(screen.getByRole("checkbox",{name:/Propose plan and program changes/}));
    fireEvent.click(screen.getByRole("radio",{name:/Other MCP client/}));
    expect(screen.getByRole("checkbox",{name:/Propose plan and program changes/})).toBeChecked();
    act(()=>auth.callback?.("INITIAL_SESSION",{user:{id:"persisted-untrusted"}}));expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button",{name:"Check connection status"}));await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(2));
    act(()=>auth.callback?.("SIGNED_IN",{user:{id:"owner-B"}}));
    await screen.findByText("No active AI connections.");
    expect(screen.getByRole("checkbox",{name:/Propose plan and program changes/})).not.toBeChecked();
    expect(screen.getByRole("radio",{name:/ChatGPT/})).toHaveAttribute("aria-checked","true");
    expect(screen.queryByText("Old owner's AI")).not.toBeInTheDocument();
    await act(async()=>{finishOld(list([{id:"stale",name:"Stale private AI",permissions:[],created_at:"2026-10-05"}],{owner:"owner-A"}));});
    expect(screen.queryByText("Stale private AI")).not.toBeInTheDocument();expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  });
  it("handles a server proof denial as one-time verification and offers separate identity email recovery",async()=>{
    const fetch=vi.fn().mockResolvedValueOnce(list([])).mockResolvedValue(Response.json({code:"email_verification_required",error:"Verify your Saker email."},{status:403}));
    vi.stubGlobal("fetch",fetch);render(<ConnectAI enabled targets={dcr} endpoint="https://saker.fit/mcp" status="identity_email_unverified"/>);
    expect(screen.getByText(/Forgot password on the AI login screen/)).toBeInTheDocument();
    const connect=screen.getByRole("button",{name:"Connect ChatGPT"});await waitFor(()=>expect(connect).toBeEnabled());fireEvent.click(connect);
    await screen.findByRole("link",{name:"Verify your Saker email"});expect(connect).toBeDisabled();expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("shows a sign-in refusal as an alert that names the setup to fix, and success as a status",()=>{
    vi.stubGlobal("fetch",vi.fn(()=>new Promise(()=>{})));
    const {unmount}=render(<ConnectAI enabled targets={dcr} endpoint="https://saker.fit/mcp" status="provider_refused" reason="api_access"/>);
    const alert=screen.getByRole("alert");
    expect(alert).toHaveTextContent("Nothing was linked");
    expect(alert).toHaveTextContent(/Application Access and allow user access for all applications/);
    expect(document.activeElement).toBe(alert);
    unmount();
    render(<ConnectAI enabled targets={dcr} endpoint="https://saker.fit/mcp" status="provider_refused" reason="PRIVATE-unknown"/>);
    expect(screen.getByRole("alert")).toHaveTextContent(/sign-in service returned an error/);
    expect(screen.queryByText(/PRIVATE/)).not.toBeInTheDocument();
  });
  it("explains before connecting that sign-in may return straight away",()=>{
    vi.stubGlobal("fetch",vi.fn(()=>new Promise(()=>{})));
    render(<ConnectAI enabled targets={dcr} endpoint="https://saker.fit/mcp"/>);
    expect(screen.getByText(/returns straight away and this page shows the result/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("offers a fresh primary sign-in after a recent password or email change blocks linking",()=>{
    vi.stubGlobal("fetch",vi.fn());render(<ConnectAI enabled={false} targets={dcr} endpoint="https://saker.fit/mcp" status="link_failed"/>);
    expect(screen.getByText(/recently changed your Saker password or email, sign out of Saker and sign in again/)).toBeInTheDocument();
  });
});
