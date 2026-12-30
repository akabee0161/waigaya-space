import { DurableObject } from "cloudflare:workers";
import { LIMITS } from "../../shared/limits";
import {
  CLOSE,
  EMOJIS,
  PING,
  PONG,
  type Comment,
  type ErrorCode,
  type Event,
  type ServerMessage,
} from "../../shared/protocol";
import { RateWindow } from "./rate-window";

const HISTORY_CHUNK = 200;
/** リアクション操作の回数は、書き込みを節約するため、接続ごとにこの回数がたまるか切断するまで保存しない */
const REACTION_COUNT_FLUSH = 100;

type CommentRow = {
  seq: number;
  content: string;
  author: string;
  created_at: string;
  image_key: string | null;
  reactions: string;
};

/** 休止しても消えないよう、WebSocket に持たせておく値。保存領域への書き込みにはならない */
interface Attachment {
  violations: number;
  /** この接続のリアクション操作のうち、まだ reactionCount に保存していない回数 */
  unsavedReactions: number;
}

/** 直近 10 秒の回数はメモリーだけで数える。休止には 10 秒以上の無通信が必要なので、消えても影響しない */
interface ConnectionState extends Attachment {
  comments: RateWindow;
  reactions: RateWindow;
}

/**
 * 1 つのイベントを受け持つ Durable Object。参加コードを名前にして 1 イベントに 1 つ作る。
 *
 * 作成されていない参加コードで呼ばれたときは、何も書き込まない。
 * 保存領域が空のままなら Durable Object は残らず、でたらめなコードを大量に試されても保存量は増えない。
 */
export class EventRoom extends DurableObject<Env> {
  private event: Event | null;
  /** 保存済みのリアクション操作の回数。まだ保存していない分は各接続が持つ */
  private reactionCount: number;
  private connections = new WeakMap<WebSocket, ConnectionState>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.event = ctx.storage.kv.get<Event>("event") ?? null;
    this.reactionCount = this.event ? (ctx.storage.kv.get<number>("reactionCount") ?? 0) : 0;
  }

  /** イベントを作る。同じ参加コードのイベントが残っていれば null を返す */
  async create(input: { code: string; title: string; description: string | null }): Promise<Event | null> {
    if (this.liveEvent()) return null;
    if (this.event) await this.clear();

    const now = Date.now();
    const event: Event = {
      eventId: crypto.randomUUID(),
      title: input.title,
      description: input.description,
      participantCode: input.code,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + LIMITS.eventLifetimeMs).toISOString(),
    };
    const { sql } = this.ctx.storage;
    sql.exec(`CREATE TABLE comments (
      seq INTEGER PRIMARY KEY,
      content TEXT NOT NULL,
      author TEXT NOT NULL,
      created_at TEXT NOT NULL,
      image_key TEXT,
      reactions TEXT NOT NULL DEFAULT '{}'
    )`);
    sql.exec("CREATE TABLE images (image_key TEXT PRIMARY KEY) WITHOUT ROWID");
    this.ctx.storage.kv.put("event", event);
    this.event = event;
    this.reactionCount = 0;
    await this.ctx.storage.setAlarm(now + LIMITS.eventLifetimeMs);
    return event;
  }

  getEvent(): Event | null {
    return this.liveEvent();
  }

  /** 画像の枠を 1 つ取る。枚数を先に数えるので、同時に送られても上限を超えない */
  reserveImage(extension: string): { imageKey: string; ttlSeconds: number } | { error: ErrorCode } {
    const event = this.liveEvent();
    if (!event) return { error: "not_found" };
    const { sql } = this.ctx.storage;
    const { count } = sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM images").one();
    if (count >= LIMITS.imagesPerEvent) return { error: "image_limit" };
    const imageKey = `images/${crypto.randomUUID()}.${extension}`;
    sql.exec("INSERT INTO images (image_key) VALUES (?)", imageKey);
    const remaining = Math.ceil((Date.parse(event.expiresAt) - Date.now()) / 1000);
    return { imageKey, ttlSeconds: Math.max(60, remaining) }; // KV の期限は 60 秒以上が必要
  }

  /** 保存に失敗した画像の枠を戻す */
  releaseImage(imageKey: string): void {
    if (this.event) this.ctx.storage.sql.exec("DELETE FROM images WHERE image_key = ?", imageKey);
  }

  /** WebSocket の接続を受ける */
  override async fetch(): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();

    // 断るときも一度つないでから閉じる。つなぐ前に断ると、画面側では理由が分からないため
    const refuse = (code: number, reason: string) => {
      server.accept();
      server.close(code, reason);
      return new Response(null, { status: 101, webSocket: client });
    };
    if (!this.liveEvent()) return refuse(CLOSE.ended, "ended");
    if (this.ctx.getWebSockets().length >= LIMITS.connectionsPerEvent) return refuse(CLOSE.full, "full");

    // 接続の確認には Durable Object を起こさずに答える
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    this.ctx.acceptWebSocket(server);
    this.sendHistory(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    if (!this.liveEvent()) return ws.close(CLOSE.ended, "ended");
    if (typeof data !== "string" || data.length > LIMITS.messageLength) return ws.close(CLOSE.abuse, "abuse");

    let message: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(data);
      if (parsed && typeof parsed === "object") message = parsed as Record<string, unknown>;
    } catch {
      // 下でまとめて不正な送信として扱う
    }
    const id = typeof message?.id === "number" ? message.id : null;

    let error: ErrorCode | null;
    if (message?.type === "comment") error = this.postComment(ws, message);
    else if (message?.type === "react") error = this.react(ws, message);
    else error = "invalid_input";

    if (!error) {
      if (id !== null) send(ws, { type: "ack", id });
      return;
    }
    send(ws, { type: "error", id, code: error });
    const state = this.connection(ws);
    state.violations++;
    keep(ws, state);
    if (state.violations >= LIMITS.violationsBeforeDisconnect) {
      this.saveReactionCount(ws);
      ws.close(CLOSE.abuse, "abuse");
    }
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    this.saveReactionCount(ws);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // すでに閉じている
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.saveReactionCount(ws);
  }

  /** 寿命が来たら、接続を閉じてイベントを丸ごと消す */
  override async alarm(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) ws.close(CLOSE.ended, "ended");
    await this.clear();
  }

  private liveEvent(): Event | null {
    return this.event && Date.parse(this.event.expiresAt) > Date.now() ? this.event : null;
  }

  private async clear(): Promise<void> {
    this.event = null;
    this.reactionCount = 0;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  private connection(ws: WebSocket): ConnectionState {
    let state = this.connections.get(ws);
    if (!state) {
      const kept = ws.deserializeAttachment() as Attachment | null;
      state = {
        comments: new RateWindow(LIMITS.commentsPerWindow, LIMITS.rateWindowMs),
        reactions: new RateWindow(LIMITS.reactionsPerWindow, LIMITS.rateWindowMs),
        violations: kept?.violations ?? 0,
        unsavedReactions: kept?.unsavedReactions ?? 0,
      };
      this.connections.set(ws, state);
    }
    return state;
  }

  private totalReactions(): number {
    return this.ctx
      .getWebSockets()
      .reduce((total, ws) => total + this.connection(ws).unsavedReactions, this.reactionCount);
  }

  private saveReactionCount(ws: WebSocket): void {
    const state = this.connection(ws);
    if (!this.event || state.unsavedReactions === 0) return;
    this.reactionCount += state.unsavedReactions;
    this.ctx.storage.kv.put("reactionCount", this.reactionCount);
    state.unsavedReactions = 0;
    keep(ws, state);
  }

  private postComment(ws: WebSocket, message: Record<string, unknown>): ErrorCode | null {
    const content = text(message.content, LIMITS.commentLength);
    const author = text(message.authorName, LIMITS.authorLength);
    if (!content || !author) return "invalid_input";
    if (!this.connection(ws).comments.take(Date.now())) return "rate_limited";

    const { sql } = this.ctx.storage;
    const imageKey = message.imageKey ?? null;
    if (imageKey !== null) {
      // このイベントで受け付けた画像だけを添付できる
      if (typeof imageKey !== "string") return "invalid_input";
      const known = sql.exec("SELECT 1 FROM images WHERE image_key = ?", imageKey).toArray().length > 0;
      if (!known) return "invalid_input";
    }

    // コメントは消さないので、最後の通し番号がそのまま件数になる
    const { last } = sql.exec<{ last: number | null }>("SELECT MAX(seq) AS last FROM comments").one();
    if ((last ?? 0) >= LIMITS.commentsPerEvent) return "comment_limit";

    const row: CommentRow = {
      seq: (last ?? 0) + 1,
      content,
      author,
      created_at: new Date().toISOString(),
      image_key: imageKey,
      reactions: "{}",
    };
    sql.exec(
      "INSERT INTO comments (seq, content, author, created_at, image_key) VALUES (?, ?, ?, ?, ?)",
      row.seq, row.content, row.author, row.created_at, row.image_key,
    );
    this.broadcast({ type: "comment", comment: this.toComment(row) });
    return null;
  }

  private react(ws: WebSocket, message: Record<string, unknown>): ErrorCode | null {
    const { commentId, emoji, action } = message;
    if (typeof emoji !== "string" || !(EMOJIS as readonly string[]).includes(emoji)) return "invalid_input";
    if (action !== "add" && action !== "remove") return "invalid_input";
    const seq = this.toSeq(commentId);
    if (seq === null) return "invalid_input";
    const state = this.connection(ws);
    if (!state.reactions.take(Date.now())) return "rate_limited";
    if (this.totalReactions() >= LIMITS.reactionsPerEvent) return "reaction_limit";

    const { sql } = this.ctx.storage;
    const [row] = sql.exec<{ reactions: string }>("SELECT reactions FROM comments WHERE seq = ?", seq).toArray();
    if (!row) return "not_found";
    const reactions = JSON.parse(row.reactions) as Record<string, number>;
    const count = reactions[emoji] ?? 0;
    if (action === "remove" && count === 0) return null; // すでに 0 なら何も変えない
    reactions[emoji] = action === "add" ? count + 1 : count - 1;
    sql.exec("UPDATE comments SET reactions = ? WHERE seq = ?", JSON.stringify(reactions), seq);

    state.unsavedReactions++;
    if (state.unsavedReactions >= REACTION_COUNT_FLUSH) this.saveReactionCount(ws);
    else keep(ws, state);
    this.broadcast({ type: "reaction", commentId: commentId as string, reactions });
    return null;
  }

  private sendHistory(ws: WebSocket): void {
    let chunk: Comment[] = [];
    for (const row of this.ctx.storage.sql.exec<CommentRow>("SELECT * FROM comments ORDER BY seq")) {
      chunk.push(this.toComment(row));
      if (chunk.length === HISTORY_CHUNK) {
        send(ws, { type: "history", comments: chunk, done: false });
        chunk = [];
      }
    }
    send(ws, { type: "history", comments: chunk, done: true });
  }

  private broadcast(message: ServerMessage): void {
    const data = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(data);
      } catch {
        // 閉じかけの接続は飛ばす
      }
    }
  }

  // コメントの ID は「イベントの ID の先頭-通し番号」。
  // 画面側はこの ID で自分のリアクションを覚えるため、別のイベントと重ならないようにする
  private toComment(row: CommentRow): Comment {
    return {
      commentId: `${this.idPrefix()}-${row.seq}`,
      content: row.content,
      authorName: row.author,
      createdAt: row.created_at,
      reactions: JSON.parse(row.reactions) as Record<string, number>,
      imageKey: row.image_key,
    };
  }

  private toSeq(commentId: unknown): number | null {
    if (typeof commentId !== "string") return null;
    const match = commentId.match(/^([0-9a-f]{8})-([1-9]\d{0,8})$/);
    return match && match[1] === this.idPrefix() ? Number(match[2]) : null;
  }

  private idPrefix(): string {
    return this.event!.eventId.slice(0, 8);
  }
}

function keep(ws: WebSocket, { violations, unsavedReactions }: Attachment): void {
  ws.serializeAttachment({ violations, unsavedReactions } satisfies Attachment);
}

function send(ws: WebSocket, message: ServerMessage): void {
  try {
    ws.send(JSON.stringify(message));
  } catch {
    // 閉じかけの接続には送れない
  }
}

/** 前後の空白を除いた文字列。空、または長すぎるときは null */
export function text(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : null;
}
