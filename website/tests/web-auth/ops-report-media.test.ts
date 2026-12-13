import { beforeEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "https://fixture.supabase.co";
const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const REPORT = "33333333-3333-4333-8333-333333333333";

const state = vi.hoisted(() => ({
  admin: true,
  auditFails: false,
  clientsCreated: 0,
  audit: [] as Array<Record<string, unknown>>,
  signed: [] as Array<{ bucket: string; path: string; expiresIn: number }>,
  report: null as Record<string, unknown> | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/env", () => ({ getSupabaseUrl: () => "https://fixture.supabase.co" }));
vi.mock("@/lib/auth/admin", () => ({
  requireAdminAction: async () => {
    if (!state.admin) throw new Error("Forbidden");
    return { id: "admin-1" };
  },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => {
    state.clientsCreated += 1;
    return {
      storage: {
        from: (bucket: string) => ({
          createSignedUrl: async (path: string, expiresIn: number) => {
            state.signed.push({ bucket, path, expiresIn });
            return {
              data: { signedUrl: `https://fixture.supabase.co/storage/v1/object/sign/${bucket}/${path}?token=t` },
              error: null,
            };
          },
        }),
      },
      from(table: string) {
        if (table === "admin_audit_logs") {
          const query: Record<string, any> = {
            insert: async (row: Record<string, unknown>) => {
              if (state.auditFails) return { error: { message: "insert failed" } };
              state.audit.push(row);
              return { error: null };
            },
          };
          for (const method of ["select", "eq", "order", "limit"]) query[method] = () => query;
          query.then = (resolve: (value: unknown) => unknown) => resolve({ data: [], error: null });
          return query;
        }
        const query: Record<string, any> = {};
        for (const method of ["select", "eq", "order", "limit", "range"]) query[method] = () => query;
        query.maybeSingle = async () => ({ data: state.report, error: null });
        query.then = (resolve: (value: unknown) => unknown) => resolve({ data: state.report ? [state.report] : [], error: null });
        return query;
      },
    };
  },
}));

import {
  REPORT_MEDIA_SIGNED_URL_SECONDS,
  parseReportMediaRef,
  resolveReportMediaRefs,
  signReportMediaPreviews,
} from "@/lib/admin/report-media";
import { getReportDetail } from "@/lib/admin/reports";

const legacyUrl = `${ORIGIN}/storage/v1/object/public/post-images/${OWNER}/1700000000000.jpg`;
const avatarUrl = `${ORIGIN}/storage/v1/object/public/post-images/${OWNER}/avatar-1.webp`;
const privatePath = `${OWNER}/posts/abc_123.jpg`;

function reportRow(snapshot: Record<string, unknown>) {
  return {
    id: REPORT,
    target_type: "post",
    target_id: "44444444-4444-4444-8444-444444444444",
    target_owner_user_id: OWNER,
    reason: "spam",
    status: "open",
    created_at: "2026-11-19T00:00:00Z",
    target_preview_snapshot: snapshot,
  };
}

describe("report media references", () => {
  const options = { supabaseOrigin: ORIGIN, ownerUserId: OWNER };

  it("parses a legacy post-images public URL into its bucket and object path", () => {
    expect(parseReportMediaRef(legacyUrl, options)).toEqual({ bucket: "post-images", path: `${OWNER}/1700000000000.jpg` });
    expect(parseReportMediaRef(`${avatarUrl}?v=2`, options)).toEqual({ bucket: "post-images", path: `${OWNER}/avatar-1.webp` });
  });

  it("treats a bare path, or a private media descriptor, as private-post-passport-media", () => {
    expect(parseReportMediaRef(privatePath, options)).toEqual({ bucket: "private-post-passport-media", path: privatePath });
    const { refs, rejected } = resolveReportMediaRefs(
      {
        image_url: legacyUrl,
        passport_media: { bucket_id: "private-post-passport-media", storage_path: privatePath, requires_signed_url: true },
      },
      options,
    );
    expect(rejected).toBe(0);
    expect(refs).toEqual([
      { bucket: "post-images", path: `${OWNER}/1700000000000.jpg` },
      { bucket: "private-post-passport-media", path: privatePath },
    ]);
  });

  it("rejects traversal, foreign hosts, other buckets and other owners' folders", () => {
    for (const ref of [
      `${OWNER}/../${OTHER}/photo.jpg`,
      `${OWNER}/./photo.jpg`,
      `${OWNER}//photo.jpg`,
      `/${OWNER}/photo.jpg`,
      `${OWNER}/photo%2e%2e.jpg`,
      `${OWNER}\\..\\photo.jpg`,
      `${ORIGIN}/storage/v1/object/public/post-images/${OWNER}/%2e%2e/${OTHER}/photo.jpg`,
      `${ORIGIN}/storage/v1/object/public/post-images/${OWNER}/..%2F${OTHER}%2Fphoto.jpg`,
      `https://evil.example/storage/v1/object/public/post-images/${OWNER}/photo.jpg`,
      `${ORIGIN}.evil.example/storage/v1/object/public/post-images/${OWNER}/photo.jpg`,
      `https://user:pass@fixture.supabase.co/storage/v1/object/public/post-images/${OWNER}/photo.jpg`,
      `${ORIGIN}/storage/v1/object/public/event-badges/${OWNER}/badge.svg`,
      `${ORIGIN}/storage/v1/object/public/private-food-scan-training/${OWNER}/scan.jpg`,
      `${ORIGIN}/storage/v1/object/public/post-images/${OTHER}/photo.jpg`,
      `${OTHER}/photo.jpg`,
      "data:image/png;base64,AAAA",
      "javascript:alert(1)",
      "photo.jpg",
    ]) {
      expect(parseReportMediaRef(ref, options), ref).toBeNull();
    }
    expect(parseReportMediaRef(privatePath, { supabaseOrigin: ORIGIN, ownerUserId: null })).toBeNull();
    expect(parseReportMediaRef(privatePath, { ...options, bucket: "event-badges" })).toBeNull();

    const { refs, rejected } = resolveReportMediaRefs(
      { image_url: "https://evil.example/x.jpg", avatar_url: `${OTHER}/a.webp`, caption: "not media" },
      options,
    );
    expect(refs).toEqual([]);
    expect(rejected).toBe(2);
  });
});

describe("signed report media previews", () => {
  beforeEach(() => {
    state.admin = true;
    state.auditFails = false;
    state.clientsCreated = 0;
    state.audit = [];
    state.signed = [];
    state.report = null;
  });

  it("signs both reference kinds in the right bucket, for five minutes, after writing the audit entry", async () => {
    const result = await signReportMediaPreviews({
      reportId: REPORT,
      refs: [
        { bucket: "post-images", path: `${OWNER}/1700000000000.jpg` },
        { bucket: "private-post-passport-media", path: privatePath },
      ],
      rejected: 1,
    });

    expect(state.signed).toEqual([
      { bucket: "post-images", path: `${OWNER}/1700000000000.jpg`, expiresIn: REPORT_MEDIA_SIGNED_URL_SECONDS },
      { bucket: "private-post-passport-media", path: privatePath, expiresIn: REPORT_MEDIA_SIGNED_URL_SECONDS },
    ]);
    expect(REPORT_MEDIA_SIGNED_URL_SECONDS).toBe(300);
    expect(result.error).toBeNull();
    expect(result.unavailable).toBe(1);
    expect(result.previews.map((preview) => preview.url)).toEqual([
      `${ORIGIN}/storage/v1/object/sign/post-images/${OWNER}/1700000000000.jpg?token=t`,
      `${ORIGIN}/storage/v1/object/sign/private-post-passport-media/${privatePath}?token=t`,
    ]);
    expect(state.audit).toEqual([
      {
        admin_user_id: "admin-1",
        action: "view_report_media",
        target_table: "content_reports",
        target_id: REPORT,
        payload: {
          audit_version: 1,
          kind: "read",
          status: "succeeded",
          objects: [
            { bucket_id: "post-images", name: `${OWNER}/1700000000000.jpg` },
            { bucket_id: "private-post-passport-media", name: privatePath },
          ],
          expires_in_seconds: 300,
        },
      },
    ]);
  });

  it("refuses a non-admin before any service-role client exists", async () => {
    state.admin = false;
    await expect(
      signReportMediaPreviews({ reportId: REPORT, refs: [{ bucket: "post-images", path: `${OWNER}/a.jpg` }], rejected: 0 }),
    ).rejects.toThrow("Forbidden");
    expect(state.clientsCreated).toBe(0);
    expect(state.signed).toEqual([]);
    expect(state.audit).toEqual([]);
  });

  it("signs and shows nothing when the audit entry cannot be written", async () => {
    state.auditFails = true;
    const result = await signReportMediaPreviews({
      reportId: REPORT,
      refs: [{ bucket: "post-images", path: `${OWNER}/a.jpg` }],
      rejected: 0,
    });
    expect(result.previews).toEqual([]);
    expect(result.error).toMatch(/audit log/);
    expect(state.signed).toEqual([]);
  });

  it("writes no audit entry when there is nothing to sign", async () => {
    const result = await signReportMediaPreviews({ reportId: REPORT, refs: [], rejected: 2 });
    expect(result).toEqual({ previews: [], unavailable: 2, error: null });
    expect(state.audit).toEqual([]);
  });

  it("report detail signs legacy and private photos and never passes foreign URLs through", async () => {
    state.report = reportRow({
      image_url: legacyUrl,
      image_urls: [privatePath, "https://evil.example/tracker.gif"],
      author_id: OWNER,
    });

    const detail = await getReportDetail(REPORT);

    expect(detail?.media.previews.map(({ bucket, path }) => ({ bucket, path }))).toEqual([
      { bucket: "post-images", path: `${OWNER}/1700000000000.jpg` },
      { bucket: "private-post-passport-media", path: privatePath },
    ]);
    expect(detail?.media.previews.every((preview) => preview.url.startsWith(`${ORIGIN}/storage/v1/object/sign/`))).toBe(true);
    expect(detail?.media.unavailable).toBe(1);
    expect(state.audit).toHaveLength(1);
    expect(detail?.media.previews.some((preview) => preview.url.includes("evil.example"))).toBe(false);
    expect(state.signed.every((call) => call.path.startsWith(`${OWNER}/`))).toBe(true);
  });
});
