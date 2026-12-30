import { DurableObject } from "cloudflare:workers";
import { LIMITS } from "../../shared/limits";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

interface CreationLog {
  /** UTC の日付の通し番号。無料枠と同じく日本時間の朝 9 時に切り替わる */
  day: number;
  /** IP アドレスをそのまま残さないためのソルト */
  salt: string;
  creations: { at: number; ip: string }[];
}

/** イベントを作った回数を数える Durable Object。サービス全体で 1 つだけ使う */
export class CreationRegistry extends DurableObject<Env> {
  /** イベントを 1 つ作ってよければ数えて true を返す */
  async claim(ip: string): Promise<boolean> {
    const now = Date.now();
    const day = Math.floor(now / DAY_MS);
    const salt = this.load(day).salt;
    const hashed = await hash(salt + ip);

    // 待っている間にほかの作成が進んでいることがあるので読み直す
    const record = this.load(day);
    if (record.creations.length >= LIMITS.eventsPerDay) return false;
    const recent = record.creations.filter((c) => c.ip === hashed && now - c.at < HOUR_MS);
    if (recent.length >= LIMITS.eventsPerIpPerHour) return false;

    record.creations.push({ at: now, ip: hashed });
    this.ctx.storage.kv.put("record", record);
    await this.ctx.storage.setAlarm((day + 1) * DAY_MS);
    return true;
  }

  /** 日が替わったら記録を消す */
  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  private load(day: number): CreationLog {
    const saved = this.ctx.storage.kv.get<CreationLog>("record");
    if (saved?.day === day) return saved;
    const record: CreationLog = { day, salt: crypto.randomUUID(), creations: [] };
    this.ctx.storage.kv.put("record", record);
    return record;
  }
}

async function hash(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
