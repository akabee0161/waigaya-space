import { env } from "cloudflare:workers";
import { listDurableObjectIds, reset, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { LIMITS } from "../../shared/limits";
import { CLOSE, CODE_PATTERN, type Event } from "../../shared/protocol";
import { clientKey } from "../src/index";
import { api, createEvent, freshIp, ORIGIN, postEvent, room, TestClient } from "./helpers";

afterEach(() => reset());

describe("イベントの作成と参照", () => {
  it("作成したイベントを参加コードで引ける", async () => {
    const res = await postEvent({ title: " 勉強会 ", description: "  " });
    expect(res.status).toBe(201);
    const event = (await res.json()) as Event;
    expect(event).toMatchObject({ title: "勉強会", description: null });
    expect(event.participantCode).toMatch(CODE_PATTERN);
    expect(Date.parse(event.expiresAt) - Date.parse(event.createdAt)).toBe(LIMITS.eventLifetimeMs);

    const found = await api(`/api/events/${event.participantCode}`);
    expect(await found.json()).toEqual(event);
  });

  it("使用中の参加コードでは作れない", async () => {
    const event = await createEvent("先に作った方");
    const again = await room(event).create({ code: event.participantCode, title: "後の方", description: null });
    expect(again).toBeNull();
    expect((await room(event).getEvent())?.title).toBe("先に作った方");
  });

  it.each([
    ["イベント名なし", {}],
    ["空白だけのイベント名", { title: "   " }],
    ["長すぎるイベント名", { title: "あ".repeat(LIMITS.titleLength + 1) }],
    ["長すぎる説明", { title: "a", description: "あ".repeat(LIMITS.descriptionLength + 1) }],
    ["文字列でないイベント名", { title: 1 }],
  ])("%s は断る", async (_name, body) => {
    const res = await postEvent(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_input" });
  });

  it("上限ちょうどの長さは受け付ける", async () => {
    const res = await postEvent({
      title: "あ".repeat(LIMITS.titleLength),
      description: "あ".repeat(LIMITS.descriptionLength),
    });
    expect(res.status).toBe(201);
  });

  it("作られていないコードは 404 で、保存領域を使わない", async () => {
    for (const code of ["ABCDEF", "abcdef", "ABC", "ABCDE0", "%E3%81%82"]) {
      expect((await api(`/api/events/${code}`)).status, code).toBe(404);
    }
    for (const id of await listDurableObjectIds(env.ROOMS)) {
      const used = await runInDurableObject(env.ROOMS.get(id), (_room, state) => [...state.storage.kv.list()].length);
      expect(used).toBe(0);
    }
  });

  it("ほかのサイトからの呼び出しは断る", async () => {
    const event = await createEvent();
    const path = `/api/events/${event.participantCode}`;
    expect((await api(path, { headers: { Origin: "https://example.com" } })).status).toBe(403);
    expect((await api(`${path}/ws`, { headers: { Origin: "https://example.com", Upgrade: "websocket" } })).status).toBe(403);
    expect((await api(path, { headers: { Origin: ORIGIN } })).status).toBe(200);
  });
});

describe("作成回数の上限", () => {
  it("1 つの IP アドレスからは 1 時間に 10 件まで", async () => {
    const ip = freshIp();
    for (let i = 0; i < LIMITS.eventsPerIpPerHour; i++) {
      expect((await postEvent({ title: `${i}` }, ip)).status).toBe(201);
    }
    const res = await postEvent({ title: "11 件目" }, ip);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "create_limit" });
    expect((await postEvent({ title: "別の IP アドレス" })).status).toBe(201);
  });

  it("サービス全体では 1 日に 50 件まで", async () => {
    for (let i = 0; i < LIMITS.eventsPerDay; i++) {
      expect((await postEvent({ title: `${i}` })).status).toBe(201);
    }
    expect((await postEvent({ title: "51 件目" })).status).toBe(429);
  });

  it("IP アドレスをそのまま保存せず、日が替わると記録を消す", async () => {
    const ip = freshIp();
    await postEvent({ title: "a" }, ip);
    const registry = env.REGISTRY.getByName("global");
    const saved = await runInDurableObject(registry, (_r, state) => JSON.stringify([...state.storage.kv.list()]));
    expect(saved).toContain("creations");
    expect(saved).not.toContain(ip);

    expect(await runDurableObjectAlarm(registry)).toBe(true);
    const left = await runInDurableObject(registry, (_r, state) => [...state.storage.kv.list()].length);
    expect(left).toBe(0);
  });

  it("IPv6 は先頭の 64 ビットでまとめる", () => {
    const key = (ip: string) => clientKey(new Request(ORIGIN, { headers: { "CF-Connecting-IP": ip } }));
    expect(key("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2");
    expect(key("2001:0DB8:0001:0002:bbbb:cccc:dddd:eeee")).toBe("2001:db8:1:2");
    expect(key("2001:db8::1")).toBe("2001:db8:0:0");
    expect(key("192.0.2.1")).toBe("192.0.2.1");
  });
});

describe("イベントの寿命", () => {
  it("期限が来ると、参加者を切断してデータをすべて消す", async () => {
    const event = await createEvent();
    const client = await TestClient.join(event.participantCode);
    await client.comment("消えるコメント");

    expect(await runDurableObjectAlarm(room(event))).toBe(true);
    await client.until(() => client.closed !== null);
    expect(client.closed?.code).toBe(CLOSE.ended);
    expect((await api(`/api/events/${event.participantCode}`)).status).toBe(404);

    const left = await runInDurableObject(room(event), async (_room, state) => ({
      keys: [...state.storage.kv.list()].length,
      tables: state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE name IN ('comments', 'images')").toArray().length,
      alarm: await state.storage.getAlarm(),
    }));
    expect(left).toEqual({ keys: 0, tables: 0, alarm: null });

    // 同じ参加コードをもう一度使える
    const again = await room(event).create({ code: event.participantCode, title: "次", description: null });
    expect(again?.title).toBe("次");
  });
});
