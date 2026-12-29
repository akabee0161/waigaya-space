import { LIMITS } from "../../../shared/limits";
import { IMAGE_EXTENSIONS } from "../../../shared/protocol";

export const ALLOWED_IMAGE_TYPES = Object.keys(IMAGE_EXTENSIONS);
/** 縮小する前の大きさの上限。大きすぎる画像でブラウザが固まるのを防ぐ */
export const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_SIDE = 1920;

export const imageUrl = (imageKey: string) => `/${imageKey}`;

// 添付可能な画像か検証し、不可ならエラーメッセージを返す
export function validateImage(file: { type: string; size: number }): string | null {
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    return "添付できる画像は JPEG / PNG / GIF / WebP のみです";
  }
  // GIF は縮小すると動かなくなるため、そのまま送れる大きさだけを受け付ける
  if (file.type === "image/gif" && file.size > LIMITS.imageBytes) {
    return "GIF のサイズは 1MB 以下にしてください";
  }
  if (file.size > MAX_SOURCE_BYTES) {
    return "画像のサイズは 20MB 以下にしてください";
  }
  return null;
}

/** 試す順番。きれいな方から始め、上限に収まった時点で決める */
export function* shrinkSteps(width: number, height: number) {
  const fit = Math.min(1, MAX_SIDE / Math.max(width, height));
  for (const scale of [1, 0.75, 0.5, 0.35]) {
    for (const quality of [0.85, 0.7, 0.55]) {
      yield {
        width: Math.max(1, Math.round(width * fit * scale)),
        height: Math.max(1, Math.round(height * fit * scale)),
        quality,
      };
    }
  }
}

/** 上限を超える画像を、上限に収まるまで縮小する。超えていなければそのまま返す */
export async function shrinkImage(file: Blob): Promise<Blob> {
  if (file.size <= LIMITS.imageBytes) return file;
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas is not available");
    for (const step of shrinkSteps(bitmap.width, bitmap.height)) {
      if (canvas.width !== step.width || canvas.height !== step.height) {
        canvas.width = step.width;
        canvas.height = step.height;
        // JPEG は透明を表せないので、背景を白にする
        context.fillStyle = "#fff";
        context.fillRect(0, 0, step.width, step.height);
        context.drawImage(bitmap, 0, 0, step.width, step.height);
      }
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", step.quality));
      if (blob && blob.size <= LIMITS.imageBytes) return blob;
    }
  } finally {
    bitmap.close();
  }
  throw new Error("image could not be shrunk");
}
