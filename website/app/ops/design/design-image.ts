import type { LoadedDesignImage } from "@/app/ops/design/design-types";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export function validateImageFile(file: File) {
  if (!ACCEPTED_IMAGE_TYPES.includes(file.type as (typeof ACCEPTED_IMAGE_TYPES)[number])) {
    return "Upload a PNG, JPG, or WEBP screenshot.";
  }

  if (file.size > MAX_IMAGE_BYTES) {
    return "File too large. Maximum upload size is 10 MB.";
  }

  return null;
}

function decodeImage(objectUrl: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();

    image.onload = () => {
      if (!image.naturalWidth || !image.naturalHeight) {
        reject(new Error("Image dimensions could not be read."));
        return;
      }

      resolve(image);
    };

    image.onerror = () => {
      reject(new Error("The uploaded screenshot could not be loaded."));
    };

    image.src = objectUrl;
  });
}

export async function loadDesignImage(file: File): Promise<LoadedDesignImage> {
  const validationError = validateImageFile(file);
  if (validationError) {
    throw new Error(validationError);
  }

  const objectUrl = URL.createObjectURL(file);

  try {
    const image = await decodeImage(objectUrl);

    return {
      fileName: file.name,
      mimeType: file.type,
      size: file.size,
      width: image.naturalWidth,
      height: image.naturalHeight,
      objectUrl,
      image,
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

export function disposeDesignImage(image: LoadedDesignImage | null) {
  if (!image) return;
  URL.revokeObjectURL(image.objectUrl);
}
