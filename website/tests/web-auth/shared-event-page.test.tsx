import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "Mozilla/5.0 (Macintosh)" }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not-found");
  },
}));
vi.mock("next/link", () => ({
  default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) =>
    React.createElement("a", { href, className }, children),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ rpc }) }));

import EventLinkPage, { generateMetadata } from "@/app/event/[id]/page";
import { parseSharedEvent, sharedEventDate } from "@/lib/share/shared-event";

const RACE = {
  schema_version: 1,
  name: "Shared 10K",
  date: "2026-03-01",
  place: "Mesa, AZ",
  url: "https://raceroster.com/events/shared",
  source: "raceroster",
  catalog_race: { id: "cur-1" },
};
const props = (id: string, finish?: string) => ({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ finish }) });
const id = (n: number) => `5e410000-0000-4000-8000-00000000000${n}`;

describe("shared race link", () => {
  afterEach(() => {
    cleanup();
    rpc.mockReset();
  });

  it("names the race, its day and its place, and keeps the page out of search", async () => {
    rpc.mockResolvedValue({ data: RACE, error: null });
    render(await EventLinkPage(props(id(1))));
    expect(rpc).toHaveBeenCalledWith("shared_event", { p_event_id: id(1) });
    expect(screen.getByRole("heading", { name: "Shared 10K" })).toBeInTheDocument();
    expect(screen.getByText("Sunday, March 1, 2026")).toHaveAttribute("datetime", "2026-03-01");
    expect(screen.getByText("Mesa, AZ")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Race page on Race Roster" })).toHaveAttribute("href", RACE.url);

    const metadata = await generateMetadata(props(id(1)));
    expect(metadata).toMatchObject({
      title: "Shared 10K",
      description: "Sunday, March 1, 2026 · Mesa, AZ",
      robots: { index: false, follow: false },
      openGraph: { title: "Shared 10K" },
    });
  });

  it("a finish-line code explains the claim, without reading or naming the race", async () => {
    rpc.mockResolvedValue({ data: RACE, error: null });
    render(await EventLinkPage(props(id(8), "ABCDE23456")));
    expect(screen.getByRole("heading", { name: "You made it. Claim your medal" })).toBeInTheDocument();
    expect(screen.queryByText("Shared 10K")).toBeNull();
    expect(await generateMetadata(props(id(8), "ABCDE23456"))).toEqual({
      title: "Claim your medal",
      robots: { index: false, follow: false },
      referrer: "no-referrer",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["the race is a RunSignup listing", { data: { ...RACE, source: "runsignup" }, error: null }],
    ["the race is not published", { data: null, error: null }],
    ["the database does not have the function yet", { data: null, error: { code: "PGRST202", message: "missing" } }],
  ])("shows the general page when %s", async (_reason, answer) => {
    rpc.mockResolvedValue(answer);
    render(await EventLinkPage(props(id(2))));
    expect(screen.getByRole("heading", { name: "This event opens in the Saker app" })).toBeInTheDocument();
    expect((await generateMetadata(props(id(2)))).title).toBe("Saker event");
  });

  it("shows the general page when the lookup fails", async () => {
    rpc.mockRejectedValue(new Error("network"));
    render(await EventLinkPage(props(id(3))));
    expect(screen.getByRole("heading", { name: "This event opens in the Saker app" })).toBeInTheDocument();
  });

  it("does not look up an address that is not an event id", async () => {
    await expect(EventLinkPage(props("not-an-id"))).rejects.toThrow("not-found");
    expect((await generateMetadata(props("not-an-id"))).title).toBe("Saker event");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses unusable answers and unsafe links", () => {
    expect(parseSharedEvent([RACE])).toBeNull();
    expect(parseSharedEvent({ ...RACE, name: " " })).toBeNull();
    expect(parseSharedEvent({ ...RACE, date: "2026-13-40" })).toBeNull();
    expect(parseSharedEvent({ ...RACE, url: "javascript:alert(1)" })?.url).toBeNull();
    expect(sharedEventDate({ date: "2026-12-31" })).toBe("Thursday, December 31, 2026");
  });
});
