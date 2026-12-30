import { env } from "cloudflare:workers";
import { reset, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { LIMITS } from "../../shared/limits";
import { api, createEvent, room, TestClient } from "./helpers";

afterEach(() => reset());

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function png(size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(PNG);
  return bytes;
}

const upload = (code: string, body: BodyInit, headers: Record<string, string> = {}) =>
  api(`/api/events/${code}/images`, { method: "POST", body, headers });

describe("画像", () => {
  it("送った画像をコメントに添付し、同じ中身で受け取れる", async () => {
    const event = await createEvent();
    const res = await upload(event.participantCode, png());
    expect(res.status).toBe(201);
    const { imageKey } = (await res.json()) as { imageKey: string };

    const client = await TestClient.join(event.participantCode);
    expect(await client.comment("写真です", { imageKey })).toBe("ok");
    expect(client.comments()[0]!.imageKey).toBe(imageKey);

    const image = await api(`/${imageKey}`);
    expect(image.status).toBe(200);
    expect(image.headers.get("Content-Type")).toBe("image/png");
    expect(image.headers.get("Cache-Control")).toContain("immutable");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(png());
  });

  it("イベントの期限までに消える", async () => {
    const event = await createEvent();
    await upload(event.participantCode, png());
    const { keys } = await env.IMAGES.list();
    expect(keys).toHaveLength(1);
    expect(Math.abs(keys[0]!.expiration! - Date.parse(event.expiresAt) / 1000)).toBeLessThan(10);
  });

  it("1MB ちょうどは受け付け、超えたら断る", async () => {
    const { participantCode } = await createEvent();
    expect((await upload(participantCode, png(LIMITS.imageBytes))).status).toBe(201);
    expect((await upload(participantCode, png(LIMITS.imageBytes + 1))).status).toBe(413);

    // 大きさを名乗らずに送られても、読みながら数えて止める
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(png(LIMITS.imageBytes));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    });
    expect((await upload(participantCode, stream)).status).toBe(413);
  });

  it("画像でない中身は、種類を偽っても断る", async () => {
    const { participantCode } = await createEvent();
    const res = await upload(participantCode, "<script>alert(1)</script>", { "Content-Type": "image/png" });
    expect(res.status).toBe(415);
    expect((await upload(participantCode, new Uint8Array(0))).status).toBe(415);
  });

  it("1 イベントに 100 枚まで。同時に送られても超えない", async () => {
    const event = await createEvent();
    await runInDurableObject(room(event), (_r, state) => {
      for (let i = 0; i < LIMITS.imagesPerEvent - 1; i++) {
        state.storage.sql.exec("INSERT INTO images VALUES (?)", `images/${i}`);
      }
    });
    const statuses = await Promise.all(
      Array.from({ length: 5 }, async () => (await upload(event.participantCode, png())).status),
    );
    expect(statuses.sort()).toEqual([201, 409, 409, 409, 409]);

    const client = await TestClient.join(event.participantCode);
    expect(await client.comment("文字だけなら送れる")).toBe("ok");
  });

  it("作られていないイベントや、無い画像は 404", async () => {
    expect((await upload("ABCDEF", png())).status).toBe(404);
    expect((await api(`/images/${crypto.randomUUID()}.png`)).status).toBe(404);
    expect((await api("/images/../../secret")).status).toBe(404);
  });
});
