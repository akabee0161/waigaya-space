# waigaya.space

イベントの参加者が、コメントや絵文字の反応をその場で送り合えるWebアプリです。登録はいらず、主催者が配る6桁の参加コードで入室します。蓄積されたデータは、イベントを作ってから72時間で自動的に消えます。

*A web app for live comments and emoji reactions at events. No sign-up; join with a six-character code. All data is deleted automatically after 72 hours. → [English README](README.en.md)*

▶ [使ってみる](https://waigaya.space)（PC・スマホ。登録はいりません）

<img src="docs/images/top.png" width="560" alt="参加コードを入力する、はじめの画面">

## できること

- **コメント:** 投稿すると、同じ部屋の全員の画面に反映される。画像も付けられる
- **リアクション:** コメントに 👍 ❤️ 😂 😮 👏 を付けたり、取り消したりできる
- **CSVで保存:** コメントの一覧をダウンロードできる
- **データは自動的に消える:** イベントを作ってから72時間で、コメント・名前・画像・リアクションがすべて消える。元には戻せない。残したいコメントは、それまでにCSVで保存する（画像は入らない）。

## 使い方

1. 主催者は「新しいイベントを作成」を押し、出てきた参加コードを参加者に伝える
2. 参加者は、参加コードを入れて入室し、名前とコメントを送る
3. コメントの「☺+」で、絵文字の反応を付ける

## 開発における工夫など

```mermaid
flowchart LR
  U["参加者のブラウザ"] --> S["画面<br>（静的ファイル）"]
  U --> W["Worker<br>（入口）"]
  W --> R["イベントごとの部屋<br>（Durable Object）"]
  W --> K["画像の置き場<br>（Workers KV）"]
```

- **高額な請求が起きない:** Cloudflare の無料プランで動作させている。使いすぎると自動的に動作が止まる。翌朝9時以降に利用再開できる。
- **特定の個人の使いすぎで全体を止めない:** 投稿の回数、同時接続数、画像の枚数などに上限を付けている。値は [`shared/limits.ts`](shared/limits.ts) に記載している。
- **同じ会場の100人を締め出さない:** 会場の Wi-Fi では全員が同じ IP アドレスに見えるので、投稿の回数は IP アドレスでなく接続ごとに数える
- **イベントごとに分ける:** 1つのイベントを1つの Durable Object が受け持ち、コメントの保存と、全員への配信を1か所で行う

## 開発

TypeScript と React で書いています。Node.js 22（22.19 以上）・24・26 以上を使います。開発とテストは手元の PC だけで完結し、Cloudflare のアカウントは要りません（データも手元に保存されます）。

```bash
npm ci
npm run build        # 初回だけ。Worker が画面のファイルを使うため
npm run dev:worker   # 1つ目の画面で動かす（API）
npm run dev          # 2つ目の画面で動かす（画面。http://localhost:5173）
npm test             # 上限や、100人の同時接続などのテスト
```

| 場所 | 中身 |
|---|---|
| `frontend/` | 画面 |
| `worker/` | API と、イベントごとの部屋 |
| `shared/` | 上限の値と、画面と API の間の決まり |

公開は、GitHub Actions を手で起動して行います。

## 詳しい文書

- [`docs/setup.md`](docs/setup.md)：Cloudflare での初回の準備、公開のしかた、レート制限の設定、上限の一覧
- [`CLAUDE.md`](CLAUDE.md)：Claude が守る決まり
