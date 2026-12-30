import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import { PONG, type Event, type ServerMessage } from "../../shared/protocol";

export const ORIGIN = "https://waigaya.space";
/** 会場の Wi-Fi を想定して、全員を同じ IP アドレスから接続させる */
export const VENUE_IP = "203.0.113.10";

let nextIp = 1;
/** 作成回数の上限にかからないよう、呼ぶたびに別の IP アドレスを返す */
export const freshIp = () => `198.51.100.${nextIp++}`;

export function api(path: string, init: RequestInit & { ip?: string } = {}): Promise<Response> {
  const { ip = VENUE_IP, ...rest } = init;
  const headers = new Headers(rest.headers);
  headers.set("CF-Connecting-IP", ip);
  return exports.default.fetch(new Request(`${ORIGIN}${path}`, { ...rest, headers }));
}

export function postEvent(body: unknown, ip = freshIp()): Promise<Response> {
  const json = JSON.stringify(body);
  return api("/api/events", {
    method: "POST",
    body: json,
    headers: { "Content-Type": "application/json", "Content-Length": String(new TextEncoder().encode(json).length) },
    ip,
  });
}

export async function createEvent(title = "テスト"): Promise<Event> {
  const res = await postEvent({ title });
  expect(res.status).toBe(201);
  return res.json();
}

export const room = (event: Event) => env.ROOMS.getByName(event.participantCode);

export class TestClient {
  readonly messages: ServerMessage[] = [];
  readonly pongs: string[] = [];
  closed: { code: number; reason: string } | null = null;
  private waiters: (() => void)[] = [];
  private nextId = 1;

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (e) => {
      if (e.data === PONG) this.pongs.push(PONG);
      else this.messages.push(JSON.parse(e.data as string) as ServerMessage);
      this.wake();
    });
    ws.addEventListener("close", (e) => {
      this.closed = { code: e.code, reason: e.reason };
      this.wake();
    });
    ws.accept();
  }

  static async open(code: string, ip = VENUE_IP): Promise<TestClient> {
    const res = await api(`/api/events/${code}/ws`, { headers: { Upgrade: "websocket", Origin: ORIGIN }, ip });
    expect(res.status).toBe(101);
    return new TestClient(res.webSocket!);
  }

  static async join(code: string, ip = VENUE_IP): Promise<TestClient> {
    const client = await TestClient.open(code, ip);
    await client.until(() => client.messages.some((m) => m.type === "history" && m.done));
    return client;
  }

  raw(data: string): void {
    this.ws.send(data);
  }

  close(): void {
    this.ws.close(1000, "bye");
  }

  /** 送って、受理か拒否の返事を待つ。受理なら "ok"、拒否ならエラーの種類を返す */
  async send(message: Record<string, unknown>): Promise<string> {
    const id = this.nextId++;
    this.raw(JSON.stringify({ ...message, id }));
    const isReply = (m: ServerMessage) => (m.type === "ack" || m.type === "error") && m.id === id;
    await this.until(() => this.messages.some(isReply));
    const reply = this.messages.find(isReply)!;
    return reply.type === "error" ? reply.code : "ok";
  }

  comment(content: string, extra: Record<string, unknown> = {}): Promise<string> {
    return this.send({ type: "comment", content, authorName: "太郎", ...extra });
  }

  react(commentId: string, emoji = "👍", action = "add"): Promise<string> {
    return this.send({ type: "react", commentId, emoji, action });
  }

  comments() {
    return this.messages.flatMap((m) => (m.type === "history" ? m.comments : m.type === "comment" ? [m.comment] : []));
  }

  /** 受信か切断のたびに確かめ、条件がそろうまで待つ */
  async until(done: () => boolean, timeoutMs = 10_000): Promise<void> {
    if (done()) return;
    let timer: number | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Timed out waiting for a message")), timeoutMs);
    });
    try {
      while (!done()) await Promise.race([new Promise<void>((resolve) => this.waiters.push(resolve)), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private wake(): void {
    for (const resolve of this.waiters.splice(0)) resolve();
  }
}
