import type { SupabaseClient } from "@supabase/supabase-js";

import { ZipWriter } from "./zip.ts";

/**
 * Where an account's own photos are, and the folder each kind gets in the ZIP.
 * The same buckets as ACCOUNT_STORAGE_BUCKETS (lib/account-deletion), so what a
 * deletion removes is what a download holds.
 */
export const PHOTO_FOLDERS = {
  "post-images": "profile-and-post-photos",
  "private-post-passport-media": "post-and-passport-photos",
  "private-progress-photos": "progress-photos",
  "private-food-scan-training": "food-scan-photos",
} as const;

type Bucket = keyof typeof PHOTO_FOLDERS;
type StorageClient = Pick<SupabaseClient, "storage">;

const PAGE = 1000;
const CONCURRENT_DOWNLOADS = 4;

interface StoredPhoto {
  bucket: Bucket;
  path: string;
  /** Where it goes in the ZIP. */
  name: string;
  modified: Date;
}

export interface PhotoResult {
  added: number;
  /** ZIP names of photos that could not be read. */
  missing: string[];
  /** Folders whose list of photos could not be read. */
  unlisted: string[];
}

function isMissingBucket(error: { message?: string }) {
  return error.message?.trim().toLowerCase() === "bucket not found";
}

async function listPhotos(client: StorageClient, bucket: Bucket, prefix: string, userId: string): Promise<StoredPhoto[]> {
  const photos: StoredPhoto[] = [];
  for (let offset = 0; ; ) {
    const { data, error } = await client.storage
      .from(bucket)
      .list(prefix, { limit: PAGE, offset, sortBy: { column: "name", order: "asc" } });
    if (error) {
      // A server without this feature has no such photos.
      if (isMissingBucket(error)) return photos;
      throw error;
    }
    for (const entry of data) {
      // Names become file names on the person's computer: nothing that leaves the folder.
      if (!entry.name || entry.name === "." || entry.name === ".." || /[\\/]/.test(entry.name)) continue;
      const path = `${prefix}/${entry.name}`;
      if (entry.id == null) {
        photos.push(...(await listPhotos(client, bucket, path, userId)));
        continue;
      }
      const modified = new Date(entry.created_at ?? "");
      photos.push({
        bucket,
        path,
        name: `photos/${PHOTO_FOLDERS[bucket]}/${path.slice(userId.length + 1)}`,
        modified: Number.isNaN(modified.getTime()) ? new Date() : modified,
      });
    }
    if (data.length < PAGE) return photos;
    offset += data.length;
  }
}

/**
 * Add every photo in the account's own folders to the ZIP. Photos go from
 * storage straight to the browser with the person's own session, so storage
 * rules apply and they never pass through this website's server.
 */
export async function addPhotos(
  client: StorageClient,
  userId: string,
  zip: ZipWriter,
  onProgress: (done: number, total: number) => void = () => undefined,
): Promise<PhotoResult> {
  const result: PhotoResult = { added: 0, missing: [], unlisted: [] };
  const photos: StoredPhoto[] = [];
  for (const bucket of Object.keys(PHOTO_FOLDERS) as Bucket[]) {
    try {
      photos.push(...(await listPhotos(client, bucket, userId, userId)));
    } catch {
      result.unlisted.push(PHOTO_FOLDERS[bucket]);
    }
  }
  onProgress(0, photos.length);
  for (let start = 0; start < photos.length; start += CONCURRENT_DOWNLOADS) {
    const batch = photos.slice(start, start + CONCURRENT_DOWNLOADS);
    const files = await Promise.all(
      batch.map(async (photo) => {
        try {
          const { data, error } = await client.storage.from(photo.bucket).download(photo.path);
          return error ? null : data;
        } catch {
          return null;
        }
      }),
    );
    for (const [index, photo] of batch.entries()) {
      const file = files[index];
      if (file && zip.fits(photo.name, file.size)) {
        await zip.add(photo.name, file, photo.modified);
        result.added += 1;
      } else {
        result.missing.push(photo.name);
      }
    }
    onProgress(Math.min(start + batch.length, photos.length), photos.length);
  }
  return result;
}

/** README.txt in the ZIP: what is where, and what is not there. */
export function readmeText(photos: PhotoResult, dataComplete: boolean): string {
  const lines = [
    "Your Saker data",
    "",
    "saker-data.json   Every record your account holds, one table at a time.",
    "photos/           Your photos. The rest of each file's path is the address the records use.",
    ...Object.entries(PHOTO_FOLDERS).map(([bucket, folder]) => `  ${folder}: "${bucket}" in the records`),
    "",
    `Photos in this download: ${photos.added}`,
  ];
  if (!dataComplete) lines.push("", 'Some records could not be read. Look for "failed" or "unavailable" in saker-data.json, and try again later.');
  if (photos.unlisted.length) lines.push("", "Photos that could not be listed, so may be missing:", ...photos.unlisted.map((name) => `  ${name}`));
  if (photos.missing.length) lines.push("", "Photos that could not be downloaded:", ...photos.missing.map((name) => `  ${name}`));
  return lines.join("\r\n") + "\r\n";
}
