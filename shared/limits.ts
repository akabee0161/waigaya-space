// 上限はすべてここで決める。画面とサーバーの両方がこの値を使う。
export const LIMITS = {
  /** コメントの文字数 */
  commentLength: 500,
  /** 投稿者名の文字数 */
  authorLength: 50,
  /** イベント名の文字数 */
  titleLength: 100,
  /** イベントの説明の文字数 */
  descriptionLength: 1000,

  /** 1 接続あたりのコメント（rateWindowMs の間に送れる件数） */
  commentsPerWindow: 5,
  /** 1 接続あたりのリアクション（rateWindowMs の間に送れる回数） */
  reactionsPerWindow: 20,
  rateWindowMs: 10_000,
  /** 上限を超えた送信や不正な送信を、この回数まで許してから切断する */
  violationsBeforeDisconnect: 20,
  /** WebSocket で受け取るメッセージの長さ */
  messageLength: 8_192,

  /** 1 イベントの同時接続（100 人 + 再接続の余裕） */
  connectionsPerEvent: 150,
  /** 1 イベントのコメント */
  commentsPerEvent: 5_000,
  /** 1 イベントの画像 */
  imagesPerEvent: 100,
  /** 1 イベントのリアクション操作（1 人の連打で 1 日の書き込み枠を使い切らせない） */
  reactionsPerEvent: 30_000,

  /** 画像の大きさ */
  imageBytes: 1024 * 1024,
  /** 縮小する前の画像の大きさ。大きすぎる画像でブラウザが固まるのを防ぐ */
  sourceImageBytes: 20 * 1024 * 1024,
  /** 縮小した画像の長い辺 */
  imageSidePixels: 1920,

  /** サービス全体で 1 日に作れるイベント（日本時間の朝 9 時に戻る） */
  eventsPerDay: 50,
  /** 1 つの IP アドレスから 1 時間に作れるイベント */
  eventsPerIpPerHour: 10,

  /** イベントの寿命。過ぎるとコメントも画像も消える */
  eventLifetimeMs: 72 * 60 * 60 * 1000,
} as const;
