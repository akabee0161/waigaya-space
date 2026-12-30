import { LIMITS } from "../../shared/limits";
import { IMAGE_EXTENSIONS } from "../../shared/protocol";

const TYPES = new Map(Object.entries(IMAGE_EXTENSIONS).map(([type, ext]) => [ext, type]));
const PATH = /^\/(images\/[0-9a-f-]{36}\.(jpg|png|gif|webp))$/;

/** 本文を上限まで読む。超えたら読むのをやめて null を返す */
export async function readLimited(request: Request): Promise<Uint8Array | null> {
  if (Number(request.headers.get("Content-Length") ?? 0) > LIMITS.imageBytes) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > LIMITS.imageBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** 名乗った種類ではなく、中身の先頭から画像の種類を見分ける */
export function detectExtension(bytes: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes[0] === 0x89 && ascii(1, 8) === "PNG\r\n\x1a\n") return "png";
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return "gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  return null;
}

export async function serveImage(pathname: string, env: Env): Promise<Response> {
  const match = pathname.match(PATH);
  const body = match ? await env.IMAGES.get(match[1]!, "stream") : null;
  if (!match || !body) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(body, {
    headers: {
      "Content-Type": TYPES.get(match[2]!)!,
      // 同じ URL の中身は変わらない。2 回目からはブラウザの保存分を使わせ、Worker の回数を節約する
      "Cache-Control": "public, max-age=259200, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}
