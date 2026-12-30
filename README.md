# waigaya.space

オンラインイベント等で使えるリアルタイムコメント Web アプリケーション。
コメントへの絵文字リアクションと、画像の添付ができます。

## アーキテクチャ

```
参加者ブラウザ
    │
    ▼
Cloudflare（waigaya.space）
    ├── 静的アセット: React の画面（Worker を起動しない）
    ├── /api/*    → Worker → Durable Object（1 イベントに 1 つ）
    │                          ├── WebSocket: コメントとリアクションの配信
    │                          └── SQLite: イベント、コメント、リアクション数
    └── /images/* → Worker → Workers KV（画像・期限つき）
```

| レイヤー | 技術 |
|---|---|
| フロントエンド | React 18 + TypeScript + Vite |
| API・リアルタイム配信 | Cloudflare Workers + Durable Objects（WebSocket Hibernation） |
| データ | Durable Objects の SQLite（コメント）、Workers KV（画像） |
| デプロイ | Wrangler + GitHub Actions（手動で起動） |

## 使いすぎへの備え

Workers の**無料プラン**で動かす前提です。無料プランは 1 日の上限に達すると課金されずに止まり、日本時間の朝 9 時に戻ります。
有料プランに変えると従量課金になり、この前提が崩れます。

1 つのイベントや 1 人の使いすぎで全体が止まりにくいよう、アプリ側にも上限があります。値は [`shared/limits.ts`](shared/limits.ts) にまとめています。

| 対象 | 上限 |
|---|---|
| コメント / 名前 / イベント名 / 説明 | 500 / 50 / 100 / 1,000 文字 |
| 1 接続あたりの投稿 | 10 秒にコメント 5 件、リアクション 20 回 |
| 1 イベント | 同時接続 150、コメント 5,000 件、リアクション操作 30,000 回、画像 100 枚 |
| 画像 | 1MB（超える画像は、20MB までなら送信前にブラウザで長い辺 1,920px 以下に縮小。GIF は縮小しない） |
| イベント作成 | 全体で 1 日 50 件、1 つの IP アドレスから 1 時間 10 件 |
| イベントの寿命 | 作成から 72 時間。コメントも画像も消える |

参加者が同じ Wi-Fi から入ると全員が同じ IP アドレスになるため、投稿の回数は IP アドレスではなく接続ごとに数えます。

## アプリの使い方

1. 主催者は「新しいイベントを作成」からイベントを作り、表示された **6 桁の参加コード**を参加者に共有する
2. 参加者は参加コードを入力して入室し、名前とコメントを送る（全員にリアルタイムで届く）
3. コメントの「☺+」から絵文字リアクションを付ける。もう一度押すと取り消せる

## ローカル開発

Node.js 22（22.19 以上）、24、または 26 以上が必要です。Cloudflare のアカウントは要りません。データは手元だけに保存されます。

```bash
npm install
npm run build        # 初回だけ。Worker が画面のファイルを必要とするため
npm run dev:worker   # ターミナル 1: Worker（http://localhost:8787）
npm run dev          # ターミナル 2: 画面（http://localhost:5173）
```

```bash
npm test             # 上限、100 人の同時接続などのテスト（先に npm run build が必要）
npm run typecheck
```

## 初回セットアップ

1. **ドメインを Cloudflare に追加する:** `waigaya.space` を無料プランで追加する。登録先のネームサーバーは、まだ変えない（変えるまで、公開中のサイトには影響しない）
2. **KV を作る:** 管理画面の Workers KV で作り、ID を `wrangler.toml` の `kv_namespaces`（2 か所）に書く。ID は秘密情報ではない。デプロイは `main` の内容で行うため、**コミットして `main` に入れる**
3. **GitHub Secrets を登録する**

   | Secret 名 | 値 |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | テンプレート「Edit Cloudflare Workers」で作り、対象を使うアカウントと `waigaya.space` に絞ったトークン |
   | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare のアカウント ID |

4. **確認用に公開する:** 「デプロイ」のとおり `preview` で起動し、`workers.dev` のアドレスで動きを確かめる

### ドメインの切り替え

`preview` で確かめた後に行います。

1. **ネームサーバーを変える:** Cloudflare の DNS に今のレコードが写っていることを確かめ、Proxy status を「DNS only」にする。DNSSEC が有効なら先に止めて、登録先でネームサーバーを Cloudflare のものに変える。この時点では、公開先はまだ変わらない
2. **レート制限を設定する:** 次の「レート制限」のとおり
3. **本番に公開する:** Cloudflare の DNS から `waigaya.space` と `www` の A・AAAA・CNAME レコードを消し、**続けてすぐに** `production` で起動する。レコードは Cloudflare が作り直す。消してからデプロイが終わるまでの数分は、サイトを開けない

### レート制限（管理画面で設定）

無料プランで使える 1 件のルールを、`waigaya.space` のセキュリティ設定（Rate limiting rules）で作ります。このルールはコードでは管理していません。

| 項目 | 値 |
|---|---|
| 対象 | パスが `/api/` または `/images/` で始まる |
| 数える単位 | IP アドレス |
| 回数 | 10 秒に 1,000 回 |
| 動作 | 10 秒間ブロック |

100 人が同じ Wi-Fi から 10 秒以内に入室すると約 700 回になるため、それを妨げない値にしています。単純な連打を遅らせるためのもので、攻撃を防ぎ切るものではありません。

## デプロイ

`main` に入れただけでは公開されません。GitHub の Actions 画面で「Deploy to Cloudflare」を選び、「Run workflow」で起動します。

| target | 公開先 |
|---|---|
| `preview` | `workers.dev` の確認用アドレス。データは本番と別（画像の保存先だけは共通） |
| `production` | https://waigaya.space |

確認用の環境は、使い終わったら `npx wrangler delete --env preview` で消します。

デプロイすると、つながっている参加者が一度切断されることがあります（自動でつなぎ直します）。イベント中は避けてください。
