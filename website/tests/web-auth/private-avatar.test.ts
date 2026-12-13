import { Blob } from "node:buffer";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ auth: vi.fn(), download: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ auth: { getUser: state.auth }, storage: { from: () => ({ download: state.download }) } }) }));
import { GET } from "@/app/api/profile-avatar/route";
import { normalizeAvatarImage } from "@/lib/settings/avatar-image";
import { avatarDisplayUrl } from "@/lib/settings/avatar-display";

const owner = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const resource = (who = owner, file = "fixture.webp") => new NextRequest(`https://app.saker.fit/api/profile-avatar?owner=${who}&file=${encodeURIComponent(file)}`);
describe("private avatar bytes and authenticated display", () => {
  beforeEach(() => {
    state.auth.mockReset().mockResolvedValue({ data: { user: { id: owner, email: "fixture@example.test", is_anonymous: false } }, error: null });
    state.download.mockReset().mockResolvedValue({ data: new Blob(["fixture"], { type: "image/webp" }), error: null });
  });
  it("does not publish a private object URL or accept a mismatched owner or traversal", () => {
    const url = `https://fixture.supabase.co/storage/v1/object/public/post-images/${owner}/fixture.webp`;
    expect(avatarDisplayUrl(url, owner)).toBe(`/api/profile-avatar?owner=${owner}&file=fixture.webp`);
    expect(avatarDisplayUrl(url, other)).toBeNull();
    expect(avatarDisplayUrl(url.replace("fixture.webp", "../private.webp"), owner)).toBeNull();
    expect(avatarDisplayUrl(url.replace("fixture.webp", "%broken"), owner)).toBeNull();
  });
  it("requires a validated session, caller Storage permission and bounded image content", async () => {
    state.auth.mockResolvedValueOnce({ data: { user: null }, error: null });
    const unauthenticated = await GET(resource());
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get("cache-control")).toBe("private, no-store");
    expect(state.download).not.toHaveBeenCalled();
    state.download.mockResolvedValueOnce({ data: null, error: { statusCode: "403" } });
    const forbidden = await GET(resource(other));
    expect(forbidden.status).toBe(404);
    expect(forbidden.headers.get("cache-control")).toBe("private, no-store");
    expect(state.download).toHaveBeenLastCalledWith(`${other}/fixture.webp`);
    const response = await GET(resource());
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("fixture");
    expect((await GET(resource(owner, "../secret.webp"))).status).toBe(404);
  });
  it("lets only the caller's browser reuse served bytes, keyed on the session cookie", async () => {
    const response = await GET(resource());
    expect(response.status).toBe(200);
    const cacheControl = response.headers.get("cache-control") ?? "";
    expect(cacheControl).toBe("private, max-age=300, stale-while-revalidate=600");
    expect(cacheControl).not.toMatch(/public|s-maxage/);
    expect(response.headers.get("vary")).toBe("Cookie");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(response.headers.get("content-type")).toBe("image/webp");
  });
  it("refuses cross-site requests without caching the refusal", async () => {
    const request = new NextRequest(`https://app.saker.fit/api/profile-avatar?owner=${owner}&file=fixture.webp`, { headers: { "sec-fetch-site": "cross-site" } });
    const response = await GET(request);
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(state.auth).not.toHaveBeenCalled();
    expect(state.download).not.toHaveBeenCalled();
  });
  it("normalizes valid pixels and strips metadata, while refusing mislabeled SVG", async () => {
    const input = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#ffffff" } }).jpeg()
      .withMetadata({ exif: { IFD0: { Artist: "Synthetic fixture metadata" } } }).toBuffer();
    const normalized = await normalizeAvatarImage(input);
    const metadata = await sharp(normalized).metadata();
    expect(metadata.format).toBe("webp");
    expect(metadata.exif).toBeUndefined();
    await expect(normalizeAvatarImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>'))).rejects.toThrow();
  });
});
