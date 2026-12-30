import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSE, PING, PONG, type Comment, type ServerMessage } from "../../shared/protocol";
import { ApiError } from "../src/api";
import { MAX_RETRIES, PING_INTERVAL_MS, REPLY_TIMEOUT_MS, RoomConnection, type RoomStatus } from "../src/room-connection";

class FakeSocket {
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  send(data: string) {
    this.sent.push(data);
  }
  close() {}
  receive(message: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  open(comments: Comment[] = []) {
    this.onopen?.();
    this.receive({ type: "history", comments, done: true });
  }
}

const comment = (n: number): Comment => ({
  commentId: `00000000-${n}`,
  content: `${n}`,
  authorName: "a",
  createdAt: "2026-01-01T00:00:00.000Z",
  reactions: {},
  imageKey: null,
});

function setup(checkEvent: () => Promise<boolean> = async () => true) {
  const sockets: FakeSocket[] = [];
  const statuses: RoomStatus[] = [];
  const histories: Comment[][] = [];
  const connection = new RoomConnection({
    url: "wss://example.test",
    checkEvent,
    createSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    onHistory: (h) => histories.push(h),
    onComment: () => {},
    onReaction: () => {},
    onStatus: (s) => statuses.push(s),
  });
  connection.start();
  return { connection, sockets, statuses, histories, last: () => sockets.at(-1)! };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const post = { type: "comment", content: "x", authorName: "a" } as const;

describe("RoomConnection", () => {
  it("分けて届く履歴を 1 つにまとめる", () => {
    const { last, histories, statuses } = setup();
    last().receive({ type: "history", comments: [comment(1)], done: false });
    expect(histories).toHaveLength(0);
    last().receive({ type: "history", comments: [comment(2)], done: true });
    expect(histories[0]!.map((c) => c.content)).toEqual(["1", "2"]);
    expect(statuses).toEqual(["open"]);
  });

  it("受理と拒否を、送ったメッセージごとに返す", async () => {
    const { connection, last } = setup();
    last().open();
    const ok = connection.send(post);
    const ng = connection.send(post);
    const [first, second] = last().sent.map((s) => JSON.parse(s) as { id: number });
    last().receive({ type: "error", id: second!.id, code: "rate_limited" });
    last().receive({ type: "ack", id: first!.id });
    await expect(ok).resolves.toBeUndefined();
    await expect(ng).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("返事が無い送信と、つながっていないときの送信は失敗にする", async () => {
    const { connection, last } = setup();
    await expect(connection.send(post)).rejects.toMatchObject({ code: "disconnected" });
    last().open();
    const lost = expect(connection.send(post)).rejects.toMatchObject({ code: "no_reply" });
    await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS);
    await lost;
  });

  it("切れたら送信中のものを失敗にし、つなぎ直して履歴を取り直す", async () => {
    const { connection, sockets, last, statuses, histories } = setup();
    last().open([comment(1)]);
    const sending = expect(connection.send(post)).rejects.toMatchObject({ code: "no_reply" });
    last().onclose!({ code: 1006 });
    await sending;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(2);
    last().open([comment(1), comment(2)]);
    expect(statuses).toEqual(["open", "reconnecting", "open"]);
    expect(histories.at(-1)).toHaveLength(2);
  });

  it.each([
    [CLOSE.ended, "ended"],
    [CLOSE.full, "full"],
    [CLOSE.abuse, "blocked"],
  ] as const)("サーバーが %s で閉じたら、つなぎ直さない", async (code, status) => {
    const { sockets, last, statuses } = setup();
    last().open();
    last().onclose!({ code });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(statuses.at(-1)).toBe(status);
    expect(sockets).toHaveLength(1);
  });

  it("1 日の上限に達していたら、つなぎ直しをやめる", async () => {
    const { sockets, last, statuses } = setup(async () => {
      throw new ApiError("unavailable");
    });
    last().onclose!({ code: 1006 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(statuses.at(-1)).toBe("unavailable");
    expect(sockets).toHaveLength(1);
  });

  it("つなぎ直した後に届いた、前の接続の確認結果は使わない", async () => {
    let fail!: (err: Error) => void;
    const { connection, sockets, last, statuses } = setup(() => new Promise((_, reject) => (fail = reject)));
    last().onclose!({ code: 1006 });
    connection.retryNow();
    last().open();
    fail(new ApiError("unavailable"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(statuses).toEqual(["reconnecting", "open"]);
    expect(sockets).toHaveLength(2);
  });

  it("失敗が続いたらやめ、画面に戻ってきたら再開する", async () => {
    const { connection, sockets, last, statuses } = setup();
    for (let i = 0; i <= MAX_RETRIES; i++) {
      last().onclose!({ code: 1006 });
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(statuses.at(-1)).toBe("unavailable");
    expect(sockets).toHaveLength(MAX_RETRIES + 1);
    connection.retryNow();
    expect(sockets).toHaveLength(MAX_RETRIES + 2);
    last().open();
    expect(statuses.at(-1)).toBe("open");
  });

  it("接続の確認に返事が無ければ、つなぎ直す", async () => {
    const { sockets, last } = setup();
    last().open();
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);
    expect(last().sent).toEqual([PING]);
    last().onmessage!({ data: PONG });
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS + 1_000);
    expect(sockets).toHaveLength(2);
  });

  it("退出した後は、つなぎ直さない", async () => {
    const { connection, sockets, last } = setup();
    last().open();
    connection.dispose();
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS * 2 + 1_000);
    expect(sockets).toHaveLength(1);
  });
});
