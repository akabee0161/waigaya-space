import { evictDurableObject, reset, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { LIMITS } from "../../shared/limits";
import { CLOSE, PING } from "../../shared/protocol";
import { createEvent, room, TestClient } from "./helpers";

afterEach(() => reset());

describe("コメントとリアクション", () => {
  it("コメントが全員に届き、後から入った人は履歴で受け取る", async () => {
    const event = await createEvent();
    const a = await TestClient.join(event.participantCode);
    const b = await TestClient.join(event.participantCode);
    expect(await a.comment(" こんにちは\n2 行目 ")).toBe("ok");
    await b.until(() => b.comments().length === 1);
    expect(b.comments()[0]).toMatchObject({ content: "こんにちは\n2 行目", authorName: "太郎", reactions: {}, imageKey: null });
    expect(a.comments()).toEqual(b.comments());

    const c = await TestClient.join(event.participantCode);
    expect(c.comments()).toEqual(a.comments());
  });

  it("リアクションの追加と取り消しが全員に届き、0 より小さくならない", async () => {
    const event = await createEvent();
    const a = await TestClient.join(event.participantCode);
    const b = await TestClient.join(event.participantCode);
    await a.comment("x");
    const { commentId } = a.comments()[0]!;

    expect(await a.react(commentId)).toBe("ok");
    expect(await b.react(commentId)).toBe("ok");
    expect(await b.react(commentId, "👍", "remove")).toBe("ok");
    expect(await b.react(commentId, "❤️", "remove")).toBe("ok"); // 0 からの取り消し
    const counts = a.messages.flatMap((m) => (m.type === "reaction" ? [m.reactions["👍"]] : []));
    expect(counts).toEqual([1, 2, 1]);

    const c = await TestClient.join(event.participantCode);
    expect(c.comments()[0]!.reactions).toEqual({ "👍": 1 });
  });

  it("別のイベントには届かない", async () => {
    const one = await createEvent();
    const two = await createEvent();
    const a = await TestClient.join(one.participantCode);
    const b = await TestClient.join(two.participantCode);
    await a.comment("1 のコメント");
    await b.comment("2 のコメント");
    expect(b.comments().map((c) => c.content)).toEqual(["2 のコメント"]);
    expect(await b.react(a.comments()[0]!.commentId)).toBe("invalid_input");
  });

  it("休止から戻った後も、接続とコメントが続く", async () => {
    const event = await createEvent();
    const a = await TestClient.join(event.participantCode);
    const b = await TestClient.join(event.participantCode);
    await a.comment("休止の前");
    await evictDurableObject(room(event), { webSockets: "hibernate" });
    expect(await a.comment("休止の後")).toBe("ok");
    await b.until(() => b.comments().length === 2);
    expect(b.comments().map((c) => c.content)).toEqual(["休止の前", "休止の後"]);
  });

  it("接続の確認に答える", async () => {
    const event = await createEvent();
    const a = await TestClient.join(event.participantCode);
    a.raw(PING);
    await a.until(() => a.pongs.length === 1);
  });

  it("作られていないイベントには、終了として答える", async () => {
    const client = await TestClient.open("ABCDEF");
    await client.until(() => client.closed !== null);
    expect(client.closed?.code).toBe(CLOSE.ended);
  });
});

describe("入力の確認", () => {
  it("長さと形をサーバーでも確かめる", async () => {
    const event = await createEvent();
    const a = await TestClient.join(event.participantCode);
    expect(await a.comment("あ".repeat(LIMITS.commentLength))).toBe("ok");
    expect(await a.comment("あ".repeat(LIMITS.commentLength + 1))).toBe("invalid_input");
    expect(await a.comment("  ")).toBe("invalid_input");
    expect(await a.comment("x", { authorName: "あ".repeat(LIMITS.authorLength + 1) })).toBe("invalid_input");
    expect(await a.comment("x", { authorName: "" })).toBe("invalid_input");
    expect(await a.comment("x", { imageKey: `images/${crypto.randomUUID()}.png` })).toBe("invalid_input");
    const { commentId } = a.comments()[0]!;
    expect(await a.react(commentId, "🍣")).toBe("invalid_input");
    expect(await a.react(commentId, "👍", "double")).toBe("invalid_input");
    expect(await a.react("1; DROP TABLE comments")).toBe("invalid_input");
    expect(await a.react(commentId.replace(/\d+$/, "999"))).toBe("not_found");
    expect(await a.send({ type: "unknown" })).toBe("invalid_input");
    expect(a.comments()).toHaveLength(1);
  });

  it("長すぎるメッセージを送った接続は切る", async () => {
    const event = await createEvent();
    const a = await TestClient.join(event.participantCode);
    a.raw("x".repeat(LIMITS.messageLength + 1));
    await a.until(() => a.closed !== null);
    expect(a.closed?.code).toBe(CLOSE.abuse);
  });
});

describe("1 接続あたりの上限", () => {
  it("コメントは 10 秒に 5 件まで。ほかの人には影響しない", async () => {
    const event = await createEvent();
    const a = await TestClient.join(event.participantCode);
    const b = await TestClient.join(event.participantCode);
    for (let i = 0; i < LIMITS.commentsPerWindow; i++) expect(await a.comment(`${i}`)).toBe("ok");
    expect(await a.comment("6 件目")).toBe("rate_limited");
    expect(await b.comment("別の人")).toBe("ok");
  });

  it("リアクションは 10 秒に 20 回まで", async () => {
    const event = await createEvent();
    const a = await TestClient.join(event.participantCode);
    await a.comment("x");
    const { commentId } = a.comments()[0]!;
    for (let i = 0; i < LIMITS.reactionsPerWindow; i++) expect(await a.react(commentId)).toBe("ok");
    expect(await a.react(commentId)).toBe("rate_limited");
  });

  it("上限を超えた送信を続けると切断する", async () => {
    const event = await createEvent();
    const a = await TestClient.join(event.participantCode);
    for (let i = 0; i < LIMITS.violationsBeforeDisconnect; i++) a.raw("not json");
    await a.until(() => a.closed !== null);
    expect(a.closed?.code).toBe(CLOSE.abuse);
  });

  it("休止をはさんでも、断られた回数を数え続ける", async () => {
    const event = await createEvent();
    const a = await TestClient.join(event.participantCode);
    for (let i = 1; i < LIMITS.violationsBeforeDisconnect; i++) expect(await a.send({ type: "x" })).toBe("invalid_input");
    await evictDurableObject(room(event), { webSockets: "hibernate" });
    a.raw("not json");
    await a.until(() => a.closed !== null);
    expect(a.closed?.code).toBe(CLOSE.abuse);
  });
});

describe("1 イベントあたりの上限", () => {
  it("同じ IP アドレスの 100 人が同時に入室し、全員の投稿が全員に届く", async () => {
    const event = await createEvent();
    const clients = await Promise.all(Array.from({ length: 100 }, () => TestClient.join(event.participantCode)));
    const results = await Promise.all(clients.map((c, i) => c.comment(`${i} 番`)));
    expect(results.every((r) => r === "ok")).toBe(true);
    await Promise.all(clients.map((c) => c.until(() => c.comments().length === 100)));

    const expected = clients[0]!.comments().map((c) => c.commentId);
    expect(new Set(expected).size).toBe(100);
    for (const c of clients) expect(c.comments().map((x) => x.commentId)).toEqual(expected);

    // 全員が同じコメントに反応しても、数え漏れがない
    await Promise.all(clients.map((c) => c.react(expected[0]!)));
    const late = await TestClient.join(event.participantCode);
    expect(late.comments()[0]!.reactions).toEqual({ "👍": 100 });
  }, 30_000);

  it("同時接続は 150 まで。誰かが抜けると入れる", async () => {
    const event = await createEvent();
    const clients = await Promise.all(
      Array.from({ length: LIMITS.connectionsPerEvent }, () => TestClient.join(event.participantCode)),
    );
    const extra = await TestClient.open(event.participantCode);
    await extra.until(() => extra.closed !== null);
    expect(extra.closed?.code).toBe(CLOSE.full);

    clients[0]!.close();
    await expect
      .poll(() => runInDurableObject(room(event), (_r, state) => state.getWebSockets().length))
      .toBeLessThan(LIMITS.connectionsPerEvent);
    const next = await TestClient.join(event.participantCode);
    expect(next.closed).toBeNull();
  }, 30_000);

  it("コメントは 5,000 件まで。上限に達しても閲覧はできる", async () => {
    const event = await createEvent();
    await runInDurableObject(room(event), (_r, state) => {
      state.storage.sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
         INSERT INTO comments (seq, content, author, created_at) SELECT i, 'c' || i, 'a', '2026-01-01T00:00:00.000Z' FROM n`,
        LIMITS.commentsPerEvent - 1,
      );
    });
    const a = await TestClient.join(event.participantCode);
    expect(a.comments()).toHaveLength(LIMITS.commentsPerEvent - 1);
    expect(await a.comment("5,000 件目")).toBe("ok");
    expect(await a.comment("5,001 件目")).toBe("comment_limit");
    const b = await TestClient.join(event.participantCode);
    expect(b.comments()).toHaveLength(LIMITS.commentsPerEvent);
    expect(b.comments().at(-1)!.content).toBe("5,000 件目");
  }, 30_000);

  it("リアクション操作は 30,000 回まで。休止と退出をはさんでも数え漏れない", async () => {
    const event = await createEvent();
    const a = await TestClient.join(event.participantCode);
    const b = await TestClient.join(event.participantCode);
    await a.comment("x");
    const { commentId } = a.comments()[0]!;
    await runInDurableObject(room(event), (_r, state) => {
      state.storage.kv.put("reactionCount", LIMITS.reactionsPerEvent - 6);
    });
    const hibernate = () => evictDurableObject(room(event), { webSockets: "hibernate" });

    await hibernate();
    for (let i = 0; i < 2; i++) {
      expect(await a.react(commentId)).toBe("ok");
      expect(await b.react(commentId)).toBe("ok");
      await hibernate();
    }
    // 退出した人の分も残る
    b.close();
    await expect
      .poll(() => runInDurableObject(room(event), (_r, state) => state.storage.kv.get("reactionCount")))
      .toBe(LIMITS.reactionsPerEvent - 4);
    await hibernate();
    expect(await a.react(commentId)).toBe("ok");
    expect(await a.react(commentId)).toBe("ok");
    expect(await a.react(commentId)).toBe("reaction_limit");
  });
});
