// 画面と Worker の間でやり取りする型

export const EMOJIS = ["👍", "❤️", "😂", "😮", "👏"] as const;

export const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** 読み間違えやすい I・O・0・1 を除いた 6 桁 */
export const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CODE_PATTERN = /^[A-HJ-NP-Z2-9]{6}$/;

export interface Event {
  eventId: string;
  title: string;
  description: string | null;
  participantCode: string;
  createdAt: string;
  expiresAt: string;
}

export interface Comment {
  commentId: string;
  content: string;
  authorName: string;
  createdAt: string;
  reactions: Record<string, number>;
  imageKey: string | null;
}

export type ErrorCode =
  | "invalid_input"
  | "not_found"
  | "forbidden"
  | "rate_limited"
  | "create_limit"
  | "comment_limit"
  | "reaction_limit"
  | "image_limit"
  | "too_large"
  | "unsupported_type"
  | "unavailable";

export type ClientMessage =
  | { type: "comment"; id: number; content: string; authorName: string; imageKey?: string }
  | { type: "react"; id: number; commentId: string; emoji: string; action: "add" | "remove" };

export type ServerMessage =
  | { type: "history"; comments: Comment[]; done: boolean }
  | { type: "comment"; comment: Comment }
  | { type: "reaction"; commentId: string; reactions: Record<string, number> }
  | { type: "ack"; id: number }
  | { type: "error"; id: number | null; code: ErrorCode };

/** WebSocket を閉じるときのコード */
export const CLOSE = {
  full: 4001,
  ended: 4002,
  abuse: 4008,
} as const;

export const PING = "ping";
export const PONG = "pong";
