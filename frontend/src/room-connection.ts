import { CLOSE, PING, PONG, type ClientMessage, type Comment, type ServerMessage } from "../../shared/protocol";
import { ApiError } from "./api";

export type RoomStatus =
  | "connecting"
  | "open"
  | "reconnecting"
  | "ended" // イベントの期限が切れた
  | "full" // 同時接続の上限
  | "blocked" // 送りすぎで切断された
  | "unavailable"; // 1 日の上限など、つなぎ直しても直らない

export interface RoomCallbacks {
  onHistory(comments: Comment[]): void;
  onComment(comment: Comment): void;
  onReaction(commentId: string, reactions: Record<string, number>): void;
  onStatus(status: RoomStatus): void;
}

export interface RoomOptions extends RoomCallbacks {
  url: string;
  /** 一度もつながらずに切れたとき、イベントが残っているかを調べる。無ければ false。使えない状態なら例外 */
  checkEvent(): Promise<boolean>;
  createSocket?(url: string): WebSocket;
}

export const PING_INTERVAL_MS = 30_000;
export const REPLY_TIMEOUT_MS = 10_000;
/** 全員が一斉につなぎ直し続けて 1 日の回数を使い切らないよう、続けて失敗したらやめる */
export const MAX_RETRIES = 8;

type Pending = { resolve(): void; reject(err: ApiError): void; timer: ReturnType<typeof setTimeout> };
type Outgoing = ClientMessage extends infer M ? (M extends ClientMessage ? Omit<M, "id"> : never) : never;

/** 切れたら自動でつなぎ直す、イベントへの WebSocket 接続 */
export class RoomConnection {
  private socket: WebSocket | null = null;
  private pending = new Map<number, Pending>();
  private history: Comment[] = [];
  private nextId = 1;
  /** 何回目の接続か。古い接続の後始末が、新しい接続の状態を変えないように使う */
  private generation = 0;
  private retries = 0;
  private awaitingPong = false;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private status: RoomStatus = "connecting";

  constructor(private readonly options: RoomOptions) {}

  start(): void {
    this.connect();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.retryTimer);
    this.dropSocket();
  }

  /** 通信が戻ったときや画面に戻ってきたときに、待たずにつなぎ直す */
  retryNow(): void {
    if (this.disposed || this.socket || !["reconnecting", "unavailable"].includes(this.status)) return;
    clearTimeout(this.retryTimer);
    this.retries = 0;
    this.setStatus("reconnecting");
    this.connect();
  }

  /** 送って、サーバーが受け付けるまで待つ。no_reply のときは、受け付けられたかどうか分からない */
  send(message: Outgoing): Promise<void> {
    const { socket } = this;
    if (!socket || this.status !== "open") return Promise.reject(new ApiError("disconnected"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.settle(id, new ApiError("no_reply")), REPLY_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ ...message, id }));
    });
  }

  private connect(): void {
    const socket = this.options.createSocket?.(this.options.url) ?? new WebSocket(this.options.url);
    let opened = false;
    this.generation++;
    this.socket = socket;
    this.history = [];
    socket.onopen = () => {
      opened = true;
    };
    socket.onmessage = (e) => {
      if (this.socket === socket) this.receive(e.data as string);
    };
    socket.onclose = (e) => {
      if (this.socket !== socket) return;
      this.dropSocket();
      void this.handleClose(e.code, opened);
    };
  }

  private receive(data: string): void {
    this.awaitingPong = false;
    if (data === PONG) return;
    const message = JSON.parse(data) as ServerMessage;
    switch (message.type) {
      case "history":
        this.history.push(...message.comments);
        if (!message.done) return;
        this.options.onHistory(this.history);
        this.history = [];
        this.retries = 0;
        this.startPing();
        this.setStatus("open");
        return;
      case "comment":
        return this.options.onComment(message.comment);
      case "reaction":
        return this.options.onReaction(message.commentId, message.reactions);
      case "ack":
        return this.settle(message.id);
      case "error":
        if (message.id !== null) this.settle(message.id, new ApiError(message.code));
    }
  }

  private async handleClose(code: number, opened: boolean): Promise<void> {
    if (code === CLOSE.ended) return this.setStatus("ended");
    if (code === CLOSE.full) return this.setStatus("full");
    if (code === CLOSE.abuse) return this.setStatus("blocked");
    this.setStatus("reconnecting");

    // つながる前に断られた理由は WebSocket では分からないので、別に問い合わせる
    if (!opened) {
      const { generation } = this;
      const result = await this.options.checkEvent().then(
        (exists) => (exists ? null : "ended"),
        (err: unknown) => (err instanceof ApiError && err.code !== "network" ? "unavailable" : null),
      );
      if (this.disposed || generation !== this.generation) return; // 待つ間に、つなぎ直されている
      if (result) return this.setStatus(result);
    }
    if (this.retries >= MAX_RETRIES) return this.setStatus("unavailable");
    // 一斉に切れた全員が同時に戻ってこないよう、間隔を延ばしながらばらつかせる
    const delay = Math.min(1_000 * 2 ** this.retries++, 30_000) * (0.5 + Math.random() / 2);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  private startPing(): void {
    clearInterval(this.pingTimer);
    this.awaitingPong = false;
    this.pingTimer = setInterval(() => {
      if (this.awaitingPong) {
        // 切れたことに気づけない場合があるので、返事が無ければこちらから切ってつなぎ直す
        this.dropSocket();
        void this.handleClose(1006, true);
        return;
      }
      this.awaitingPong = true;
      this.socket?.send(PING);
    }, PING_INTERVAL_MS);
  }

  private dropSocket(): void {
    clearInterval(this.pingTimer);
    const { socket } = this;
    this.socket = null;
    socket?.close();
    for (const id of [...this.pending.keys()]) this.settle(id, new ApiError("no_reply"));
  }

  private settle(id: number, err?: ApiError): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (err) pending.reject(err);
    else pending.resolve();
  }

  private setStatus(status: RoomStatus): void {
    if (this.disposed || this.status === status) return;
    this.status = status;
    this.options.onStatus(status);
  }
}
