# waigaya.space - CLAUDE.md

オンラインイベント等で使えるリアルタイムコメント Web アプリケーション。概要は README.md、上限の一覧とセットアップは docs/setup.md を参照。

## ディレクトリ構成

```
waigaya-space/
├── shared/
│   ├── limits.ts               # 上限の値（画面とサーバーの両方が使う）
│   └── protocol.ts             # 画面と Worker の間の型、切断コード
├── worker/
│   ├── src/index.ts            # 入口。/api/* と /images/* を受ける
│   ├── src/room.ts             # EventRoom: 1 イベントを受け持つ Durable Object
│   ├── src/registry.ts         # CreationRegistry: イベント作成の回数を数える Durable Object
│   ├── src/images.ts           # 画像の確認と配信
│   ├── src/rate-window.ts      # 直近 N 秒の回数制限
│   └── test/                   # workerd 上で動くテスト
├── frontend/
│   ├── src/api.ts              # HTTP の呼び出しとエラー文言
│   ├── src/room-connection.ts  # WebSocket 接続（自動再接続・受理の確認）
│   ├── src/hooks/useRoom.ts    # 接続を React につなぐフック
│   ├── src/components/         # JoinEvent / CreateEvent / EventRoom / CommentList
│   ├── src/utils/image.ts      # 画像の確認と縮小
│   └── test/
├── .github/workflows/
│   ├── ci.yml                  # ビルドとテスト
│   └── cloudflare.yml          # デプロイ（手動で起動）
└── wrangler.toml
```

## 守ること

- **請求を膨らませないことが第一。** Workers の無料プランで動かす。R2 など、無料枠を超えると課金されるサービスを足さない
- **静的アセットの配信で Worker を起動しない。** `run_worker_first` に足すのは、Worker の処理が必要なパスだけにする（1 日 10 万回の枠を使うため）
- **上限の値は `shared/limits.ts` だけで変える。** docs/setup.md の表も合わせて直す
- **`workers_dev` と `preview_urls` は本番で `false` のまま。** 開くとレート制限を通らない入口ができる
- **作られていない参加コードでは、Durable Object に何も書き込まない。** 空のままなら Durable Object は残らず、保存量が増えない

## API

| メソッドとパス | 内容 |
|---|---|
| `POST /api/events` | イベントを作る `{ title, description? }` |
| `GET /api/events/:code` | 参加コードからイベントを引く |
| `GET /api/events/:code/ws` | WebSocket。つなぐと履歴が届く |
| `POST /api/events/:code/images` | 画像を保存し `imageKey` を返す（本文は画像そのもの） |
| `GET /images/:key` | 画像を配信する |

失敗したときは `{ "error": "<ErrorCode>" }` を返す。種類は `shared/protocol.ts` の `ErrorCode`。

## 仕様

### イベントとコメント

- 参加コードがそのまま Durable Object の名前になる。1 イベントに 1 つ
- 作成から 72 時間でアラームが動き、接続を閉じて `deleteAll()` で丸ごと消す
- コメントの ID は「イベント ID の先頭 8 桁-通し番号」。通し番号の最大がそのまま件数になる（コメントは消さない）
- Durable Object は、つながったままでも 10 秒ほど無通信が続くと休止し、メモリーの値が消える
  - 直近 10 秒の回数はメモリーだけで数える。休止したときには 10 秒を過ぎているので影響しない
  - 断られた回数（20 回で切断）と、まだ保存していないリアクションの回数は、WebSocket に持たせて（`serializeAttachment`）休止後も続きから数える
- リアクションの累計は、接続ごとに 100 回たまるか切断したときに保存する（書き込みの節約）。デプロイなどで全接続が突然切れたときだけ、未保存の分が数えられない
- 接続を断るとき（満員・終了）は、一度つないでから理由つきのコードで閉じる。つなぐ前に断ると、ブラウザでは理由が分からないため

### 画像

- 1MB まで。超える画像はブラウザで縮小して JPEG にする。GIF は縮小すると動かなくなるため、1MB を超えるものは断る
- 種類は名乗った Content-Type ではなく、中身の先頭から判定する
- コメントに添付できるのは、そのイベントで受け付けた `imageKey` だけ
- KV の期限はイベントの期限に合わせる
- 画像のみの投稿は不可（テキスト必須）。CSV には画像を含めず、本文末尾に `[画像添付]` を付ける

### 画面

- 入室中の URL は `/e/<参加コード>`。リロード時は参加コードから復元する
- パソコンでは送信は Enter、改行は Shift+Enter（IME 変換中は送信しない）。指で操作する端末（`pointer: coarse`）では Enter は改行で、送信はボタンのみ
- 入力欄は 1 行から約 6 行まで高さが伸び、添付・送信ボタンは入力欄の枠の下側に並ぶ
- 画面の幅が 600px 以下では、ヘッダーにイベント名（1 行で省略）と参加コードだけを出し、残りは ⋯ のメニューにしまう（⋯・メニューの外・Esc で閉じる）。ルーム全体の高さは `100dvh`（未対応なら `100vh`）
- 画像をクリックすると画面上のポップアップで拡大表示する（背景のタップ・✕・Esc で閉じる）
- 入室時はスクロールの動きを見せずに一番下から表示する。入室直後は、利用者が自分でスクロールするまで（最長 10 秒）画像の読み込みで高さが変わっても一番下に合わせ続ける
- 絵文字は `["👍", "❤️", "😂", "😮", "👏"]` で固定。自分が付けたリアクションは localStorage の `waigaya_reacted_{commentId}` に覚え、もう一度押すと取り消す
- 切断されたら間隔を延ばしながらつなぎ直す。続けて 8 回失敗したらやめ、画面に戻ってきたときか通信が戻ったときに再開する

## テスト

- `npm run build` の後に `npm test`
- `worker/test` は Cloudflare と同じ実行環境（workerd）で動く。同じ IP アドレスからの 100 人の同時参加と、各上限を確かめている
- 画像の縮小（canvas）と見た目は自動テストの対象外。変えたらブラウザで確かめる
