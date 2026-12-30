import { afterEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "../../shared/limits";
import { shrinkImage, shrinkSteps, validateImage } from "../src/utils/image";

afterEach(() => void vi.unstubAllGlobals());

describe("画像の確認と縮小", () => {
  it("種類と大きさを確かめる", () => {
    expect(validateImage({ type: "image/jpeg", size: LIMITS.imageBytes + 1 })).toBeNull();
    expect(validateImage({ type: "image/jpeg", size: LIMITS.sourceImageBytes + 1 })).toContain("20MB");
    expect(validateImage({ type: "image/gif", size: LIMITS.imageBytes })).toBeNull();
    expect(validateImage({ type: "image/gif", size: LIMITS.imageBytes + 1 })).toContain("1MB");
    expect(validateImage({ type: "image/heic", size: 1 })).toContain("JPEG");
  });

  it("上限以下の画像は、そのまま返す", async () => {
    const blob = new Blob([new Uint8Array(LIMITS.imageBytes)], { type: "image/png" });
    expect(await shrinkImage(blob)).toBe(blob);
  });

  it("canvas の最初の寸法と同じ大きさの画像でも、描いてから書き出す", async () => {
    const drawImage = vi.fn();
    const canvas = {
      width: 300,
      height: 150,
      getContext: () => ({ fillRect: vi.fn(), drawImage }),
      toBlob: (done: (blob: Blob) => void) => done(new Blob(["x"], { type: "image/jpeg" })),
    };
    vi.stubGlobal("createImageBitmap", async () => ({ width: 300, height: 150, close: vi.fn() }));
    vi.stubGlobal("document", { createElement: () => canvas });
    expect((await shrinkImage(new Blob([new Uint8Array(LIMITS.imageBytes + 1)]))).type).toBe("image/jpeg");
    expect(drawImage).toHaveBeenCalledOnce();
  });

  it("縦横の比を保ち、長い辺を 1920 以下にしてから小さくしていく", () => {
    const steps = [...shrinkSteps(4000, 3000)];
    expect(steps[0]).toEqual({ width: 1920, height: 1440, quality: 0.85 });
    expect(steps.at(-1)).toEqual({ width: 672, height: 504, quality: 0.55 });
    expect([...shrinkSteps(800, 600)][0]).toMatchObject({ width: 800, height: 600 });
  });
});
