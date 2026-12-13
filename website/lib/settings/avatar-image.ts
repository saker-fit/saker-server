import "server-only";
import sharp from "sharp";

/** Decode bounded static pixels, resize, and strip EXIF/location metadata. */
export async function normalizeAvatarImage(input: Uint8Array): Promise<Buffer> {
  const image = sharp(input, { limitInputPixels: 16_777_216, animated: false });
  const info = await image.metadata();
  if (!info.format || !["png", "jpeg", "webp"].includes(info.format) || !info.width || !info.height ||
      info.width > 4096 || info.height > 4096 || (info.pages ?? 1) !== 1) throw new Error("Unsupported avatar image");
  return image.rotate().resize(512, 512, { fit: "cover", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
}
