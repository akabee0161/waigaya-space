import { LIMITS } from "../../shared/limits";
import { CODE_CHARS, CODE_PATTERN, type ErrorCode } from "../../shared/protocol";
import { detectExtension, readLimited, serveImage } from "./images";
import { text } from "./room";

export { EventRoom } from "./room";
export { CreationRegistry } from "./registry";

const STATUS: Record<ErrorCode, number> = {
  invalid_input: 400,
  forbidden: 403,
  not_found: 404,
  too_large: 413,
  unsupported_type: 415,
  rate_limited: 429,
  create_limit: 429,
  comment_limit: 409,
  reaction_limit: 409,
  image_limit: 409,
  unavailable: 503,
};

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/images/")) {
        return request.method === "GET" ? await serveImage(url.pathname, env) : fail("not_found");
      }
      return await handleApi(request, url, env);
    } catch (err) {
      // 1 日の無料枠を使い切ると、Durable Objects や KV の呼び出しが例外になる
      console.error(err);
      return fail("unavailable");
    }
  },
} satisfies ExportedHandler<Env>;

async function handleApi(request: Request, url: URL, env: Env): Promise<Response> {
  if (!isSameOrigin(request, url)) return fail("forbidden");

  if (url.pathname === "/api/events") {
    return request.method === "POST" ? createEvent(request, env) : fail("not_found");
  }

  const match = url.pathname.match(/^\/api\/events\/([^/]+)(\/ws|\/images)?$/);
  // 形の合わないコードでは Durable Object を呼ばない
  if (!match || !CODE_PATTERN.test(match[1]!)) return fail("not_found");
  const room = env.ROOMS.getByName(match[1]!, { locationHint: "apac" });

  if (match[2] === "/ws") {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return fail("invalid_input");
    return room.fetch(request);
  }
  if (match[2] === "/images") {
    return request.method === "POST" ? uploadImage(request, env, room) : fail("not_found");
  }
  if (request.method !== "GET") return fail("not_found");
  const event = await room.getEvent();
  return event ? json(event) : fail("not_found");
}

async function createEvent(request: Request, env: Env): Promise<Response> {
  // イベント名と説明の上限より十分に大きい値で、読む量を抑える
  if (Number(request.headers.get("Content-Length") ?? Infinity) > 16_384) return fail("too_large");
  const body = (await request.json().catch(() => null)) as { title?: unknown; description?: unknown } | null;
  const title = text(body?.title, LIMITS.titleLength);
  const hasDescription = typeof body?.description === "string" && body.description.trim() !== "";
  const description = hasDescription ? text(body?.description, LIMITS.descriptionLength) : null;
  if (!title || (hasDescription && !description)) return fail("invalid_input");

  const allowed = await env.REGISTRY.getByName("global", { locationHint: "apac" }).claim(clientKey(request));
  if (!allowed) return fail("create_limit");

  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateCode();
    const event = await env.ROOMS.getByName(code, { locationHint: "apac" }).create({ code, title, description });
    if (event) return json(event, 201);
  }
  throw new Error("Could not find an unused participant code");
}

async function uploadImage(request: Request, env: Env, room: ReturnType<Env["ROOMS"]["getByName"]>): Promise<Response> {
  const bytes = await readLimited(request);
  if (!bytes) return fail("too_large");
  const extension = detectExtension(bytes);
  if (!extension) return fail("unsupported_type");

  const reserved = await room.reserveImage(extension);
  if ("error" in reserved) return fail(reserved.error);
  try {
    await env.IMAGES.put(reserved.imageKey, bytes, { expirationTtl: reserved.ttlSeconds });
  } catch (err) {
    await room.releaseImage(reserved.imageKey);
    throw err;
  }
  return json({ imageKey: reserved.imageKey }, 201);
}

/** ほかのサイトのページから、見た人のブラウザを使って呼ばれるのを防ぐ */
function isSameOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  const isLocal = (host: string) => host === "localhost" || host === "127.0.0.1";
  try {
    const { host, hostname } = new URL(origin);
    return host === url.host || (isLocal(hostname) && isLocal(url.hostname));
  } catch {
    return false;
  }
}

/** 作成回数を数える単位。IPv6 は 1 つの契約に広い範囲が割り当てられるため、先頭の 64 ビットでまとめる */
export function clientKey(request: Request): string {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  if (!ip.includes(":")) return ip;
  const [head = "", tail] = ip.split("::");
  const left = head.split(":").filter(Boolean);
  if (tail !== undefined) {
    const right = tail.split(":").filter(Boolean);
    while (left.length + right.length < 8) left.push("0");
    left.push(...right);
  }
  return left.slice(0, 4).map((part) => part.replace(/^0+(?=.)/, "").toLowerCase()).join(":");
}

function generateCode(): string {
  // 32 文字から選ぶので、1 バイトの余りに偏りは出ない
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function fail(error: ErrorCode): Response {
  return json({ error }, STATUS[error]);
}
