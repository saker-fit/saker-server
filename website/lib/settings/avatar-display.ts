import { PROFILE_AVATAR_BUCKET, hostedProfileAvatarPath } from "./validation";

export const avatarOwnerPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const avatarFilePattern = /^[a-z0-9_-]{1,100}\.(?:png|jpe?g|webp)$/i;

/** Stored URLs are stable object references; private bytes require live auth. */
export function avatarDisplayUrl(raw: string | null | undefined, expectedOwner: string): string | null {
  if (!raw) return null;
  let path: string | null;
  try { path = hostedProfileAvatarPath(raw); } catch { return null; }
  // A hosted bucket reference that fails to parse is never shown raw; other legacy references are preserved and CSP still limits their origin.
  if (!path) return raw.includes(`/${PROFILE_AVATAR_BUCKET}/`) || raw.includes("/profile-avatars/") ? null : raw;
  const parts = path.split("/");
  if (parts.length !== 2 || parts[0] !== expectedOwner || !avatarOwnerPattern.test(parts[0]) || !avatarFilePattern.test(parts[1])) return null;
  return `/api/profile-avatar?owner=${encodeURIComponent(parts[0])}&file=${encodeURIComponent(parts[1])}`;
}
