import { describe, expect, it } from "vitest";
import { LIMITS } from "../../shared/limits";
import { MAX_SOURCE_BYTES, shrinkImage, shrinkSteps, validateImage } from "../src/utils/image";

describe("画像の確認と縮小", () => {
  it("種類と大きさを確かめる", () => {
    expect(validateImage({ type: "image/jpeg", size: LIMITS.imageBytes + 1 })).toBeNull();
    expect(validateImage({ type: "image/jpeg", size: MAX_SOURCE_BYTES + 1 })).toContain("20MB");
    expect(validateImage({ type: "image/gif", size: LIMITS.imageBytes })).toBeNull();
    expect(validateImage({ type: "image/gif", size: LIMITS.imageBytes + 1 })).toContain("1MB");
    expect(validateImage({ type: "image/heic", size: 1 })).toContain("JPEG");
  });

  it("上限以下の画像は、そのまま返す", async () => {
    const blob = new Blob([new Uint8Array(LIMITS.imageBytes)], { type: "image/png" });
    expect(await shrinkImage(blob)).toBe(blob);
  });

  it("縦横の比を保ち、長い辺を 1920 以下にしてから小さくしていく", () => {
    const steps = [...shrinkSteps(4000, 3000)];
    expect(steps[0]).toEqual({ width: 1920, height: 1440, quality: 0.85 });
    expect(steps.at(-1)).toEqual({ width: 672, height: 504, quality: 0.55 });
    expect([...shrinkSteps(800, 600)][0]).toMatchObject({ width: 800, height: 600 });
  });
});
