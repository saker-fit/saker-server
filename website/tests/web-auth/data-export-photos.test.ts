// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { addPhotos, readmeText } from "@/lib/data-export/photos";
import { ZipWriter, crc32 } from "@/lib/data-export/zip";

/** Names and contents by the central directory, checking each entry against its local header. */
async function readZip(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const files: Record<string, string> = {};
  let at = view.getUint32(end + 16, true);
  for (let index = 0; index < view.getUint16(end + 10, true); index++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const [crc, size, nameLength, local] = [view.getUint32(at + 16, true), view.getUint32(at + 24, true), view.getUint16(at + 28, true), view.getUint32(at + 42, true)];
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    expect(view.getUint32(local, true)).toBe(0x04034b50);
    expect(view.getUint32(local + 14, true)).toBe(crc);
    const data = bytes.subarray(local + 30 + nameLength, local + 30 + nameLength + size);
    expect(crc32(data)).toBe(crc);
    files[name] = new TextDecoder().decode(data);
    at += 46 + nameLength;
  }
  expect(at).toBe(end);
  return files;
}

type Entry = { name: string; id: string | null; created_at?: string };

function storage(folders: Record<string, Entry[] | { message: string }>, unreadable: string[] = []) {
  const download = vi.fn(async (bucket: string, path: string) =>
    unreadable.includes(path) ? { data: null, error: { message: "boom" } } : { data: new Blob([`${bucket}:${path}`]), error: null },
  );
  const from = (bucket: string) => ({
    list: async (prefix: string, { limit, offset }: { limit: number; offset: number }) => {
      const found = folders[`${bucket}/${prefix}`] ?? [];
      return Array.isArray(found) ? { data: found.slice(offset, offset + limit), error: null } : { data: null, error: found };
    },
    download: (path: string) => download(bucket, path),
  });
  return { client: { storage: { from } } as any, download };
}

describe("photos in the data download", () => {
  it("computes the standard CRC-32, in one go or in pieces", () => {
    const bytes = new TextEncoder().encode("123456789");
    expect(crc32(bytes)).toBe(0xcbf43926);
    expect(crc32(bytes.subarray(4), crc32(bytes.subarray(0, 4)))).toBe(0xcbf43926);
  });

  it("adds the photos of every bucket, in subfolders too, only from the account's own folder", async () => {
    const { client, download } = storage({
      "post-images/me": [{ name: "avatar.jpg", id: "1" }, { name: "posts", id: null }],
      "post-images/me/posts": [{ name: "naïve.jpg", id: "2" }, { name: "..", id: "3" }],
      "post-images/other": [{ name: "theirs.jpg", id: "4" }],
      "private-progress-photos/me": [{ name: "front.webp", id: "5", created_at: "2026-12-01T10:00:00Z" }],
      "private-food-scan-training/me": { message: "Bucket not found" },
    });
    const zip = new ZipWriter();
    const progress = vi.fn();
    const result = await addPhotos(client, "me", zip, progress);
    expect(result).toEqual({ added: 3, missing: [], unlisted: [] });
    expect(await readZip(zip.finish())).toEqual({
      "photos/profile-and-post-photos/avatar.jpg": "post-images:me/avatar.jpg",
      "photos/profile-and-post-photos/posts/naïve.jpg": "post-images:me/posts/naïve.jpg",
      "photos/progress-photos/front.webp": "private-progress-photos:me/front.webp",
    });
    expect(download.mock.calls.every(([, path]) => path.startsWith("me/"))).toBe(true);
    expect(progress).toHaveBeenLastCalledWith(3, 3);
  });

  it("reads folders of more than one page", async () => {
    const many = Array.from({ length: 1001 }, (_, index) => ({ name: `${index}.jpg`, id: String(index) }));
    const { client } = storage({ "private-post-passport-media/me": many });
    expect((await addPhotos(client, "me", new ZipWriter())).added).toBe(1001);
  });

  it("names what it could not list or download, in the result and the README", async () => {
    const { client } = storage(
      { "post-images/me": [{ name: "a.jpg", id: "1" }, { name: "b.jpg", id: "2" }], "private-progress-photos/me": { message: "timeout" } },
      ["me/b.jpg"],
    );
    const result = await addPhotos(client, "me", new ZipWriter());
    expect(result).toEqual({ added: 1, missing: ["photos/profile-and-post-photos/b.jpg"], unlisted: ["progress-photos"] });
    const text = readmeText(result, false);
    expect(text).toContain("b.jpg");
    expect(text).toContain("progress-photos");
    expect(text).toMatch(/Some records could not be read/);
  });

  it("refuses an entry that would pass the ZIP format's limit", () => {
    expect(new ZipWriter().fits("a.jpg", 5_000_000)).toBe(true);
    expect(new ZipWriter().fits("a.jpg", 0xffffffff)).toBe(false);
  });
});
