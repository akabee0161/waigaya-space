import type { ErrorCode, Event } from "../../shared/protocol";

export type FailureCode = ErrorCode | "network" | "disconnected" | "no_reply";

/** サーバーに断られた、またはつながらなかったことを表す */
export class ApiError extends Error {
  constructor(readonly code: FailureCode) {
    super(code);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError("network");
  }
  if (res.ok) return (await res.json()) as T;
  const body = (await res.json().catch(() => null)) as { error?: ErrorCode } | null;
  // 1 日の無料枠を使い切ると、Worker は動かず Cloudflare のエラーが返る（JSON ではない）
  throw new ApiError(body?.error ?? "unavailable");
}

const eventPath = (code: string) => `/api/events/${encodeURIComponent(code)}`;

export const createEvent = (input: { title: string; description?: string }) =>
  request<Event>("/api/events", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });

/** 参加コードのイベントを返す。無ければ null */
export async function findEvent(code: string): Promise<Event | null> {
  try {
    return await request<Event>(eventPath(code));
  } catch (err) {
    if (err instanceof ApiError && err.code === "not_found") return null;
    throw err;
  }
}

/** 画像を保存し、コメントに添付する imageKey を返す */
export async function uploadImage(code: string, image: Blob): Promise<string> {
  const { imageKey } = await request<{ imageKey: string }>(`${eventPath(code)}/images`, {
    method: "POST",
    headers: { "Content-Type": image.type },
    body: image,
  });
  return imageKey;
}

export function roomSocketUrl(code: string): string {
  const url = new URL(`${eventPath(code)}/ws`, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

export const UNAVAILABLE_MESSAGE =
  "現在ご利用いただけません。1 日の利用上限に達した場合は、朝 9 時以降にもう一度お試しください";

const MESSAGES: Partial<Record<FailureCode, string>> = {
  invalid_input: "入力した内容を受け付けられませんでした",
  not_found: "イベントが見つかりません。終了した可能性があります",
  rate_limited: "少し待ってから送信してください",
  create_limit: "イベントを作成できる上限に達しました。時間をおいて作成してください",
  comment_limit: "このイベントのコメントが上限に達しました",
  reaction_limit: "このイベントのリアクションが上限に達しました",
  image_limit: "このイベントの画像が上限に達しました。文字だけなら投稿できます",
  too_large: "画像が大きすぎます",
  unsupported_type: "添付できる画像は JPEG / PNG / GIF / WebP のみです",
  unavailable: UNAVAILABLE_MESSAGE,
  network: "通信できませんでした。接続を確認してください",
  no_reply: "返事がありませんでした。投稿されたか確認してから、もう一度お試しください",
  disconnected: "接続が切れています。つながるまでお待ちください",
};

export function messageFor(err: unknown, fallback: string): string {
  return (err instanceof ApiError && MESSAGES[err.code]) || fallback;
}
