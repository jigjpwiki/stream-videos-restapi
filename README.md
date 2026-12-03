# stream-videos-restapi

YouTube動画記録 自動更新システム。複数ライバーのYouTubeチャンネルから動画情報を定期取得し、WIKIWIKI の各ライバーページへ自動追記する。

## ライバーの追加・変更（ここから）

**[登録ファイルを開く](00-livers.json) / [GitHubで直接編集する](https://github.com/jigjpwiki/stream-videos-restapi/edit/main/00-livers.json)**

1. `00-livers.json` の配列末尾にライバー情報を追加（既存の最後の要素との間にカンマを入れる）。
2. `youtubeChannelId` は `UC` から始まる24文字のチャンネルIDを指定する（@ハンドルやURLではない）。
3. `wikiPageName` は実際の動画一覧ページ名、`enabled` は動画自動取得を有効にするなら `true`、停止するなら `false`。
4. main にコミットすると定期同期で反映される。新規チャンネルの初回取得は日数制限なしで、公開済み動画を uploads の先頭から順に取得する。登録人数の変更に伴うコードやテストの修正は不要。

既存のWikiページに必要な見出しがあることを確認してください。無効化したライバーも既存動画の分類巡回対象には残ります。完全に巡回対象から外すには登録を削除してください（既存Wiki本文は削除しません）。

ローカルで登録内容だけを確認するには `npm run livers:check`（APIキー不要）。

## 過去動画の個別取得（バックフィル）

[Actions → Update Videos / Backfill](https://github.com/jigjpwiki/stream-videos-restapi/actions/workflows/update-videos.yml) の Run workflow で、`liver_name` に登録名（例：なる）またはチャンネルIDを入力する。空欄なら通常巡回。

| 入力 | 意味 |
| --- | --- |
| `dry_run` | trueでプレビューのみ（既定）、falseで本番更新（書込許可も必要） |
| `history_mode: all` | 全期間取得。途中なら続きから |
| `history_mode: days` | 現在から指定日数だけ遡る（`days_back`: 1〜365） |
| `history_mode: restart` | 全期間取得を先頭からやり直す（古いカーソルの復旧にも） |

全期間取得は1回に最大50動画IDを処理し、次ページは定期同期または同じライバーの手動実行で継続する。成功確認後だけ進捗を保存し、Dry Runでは保存しない。通常更新は14日間の重複確認を維持する。既存登録済みライバーの全期間再取得は自動開始せず、個別指定する。Wiki本文・分類管理の重複防止を維持し、削除済み・非公開・開始前・配信中の動画は対象外。uploadsの変更でページトークンが無効になった場合はrestartで再走査できる。

## 構成

```
00-livers.json             # ライバー登録ファイル（ここを編集）
src/
├─ config/
│  └─ livers.js            # 共通読み込み・入力検証
├─ services/
│  ├─ youtube.js           # YouTube Data API v3 クライアント
│  ├─ wikiwiki.js          # WIKIWIKI REST API クライアント
│  └─ storage.js           # キャッシュ・状態ファイル管理
├─ formatter/
│  └─ wikiTextFormatter.js # Wiki 記法生成・挿入ロジック
├─ jobs/
│  └─ updateVideos.js      # 1ライバー分の更新ジョブ
└─ index.js                # エントリポイント（バッチ制御）
data/
├─ videos-cache.json       # 登録済み動画 ID キャッシュ
└─ update-state.json       # 対象別の最終成功・失敗状態
.github/workflows/
└─ update-videos.yml       # GitHub Actions 定期実行
```

## セットアップ

### 1. ライバー設定

`00-livers.json` を編集してライバー情報を登録する（ルート直下の唯一の登録ファイル）。

```json
[
  {
    "name": "ライバー名",
    "youtubeChannelId": "UCxxxxxxxxxxxxxxxxxxxxxx",
    "wikiPageName": "ライバー名/動画一覧",
    "enabled": true
  }
]
```

### 2. GitHub Secrets 登録

| シークレット名     | 内容                                |
| ----------------- | ----------------------------------- |
| `YOUTUBE_API_KEY` | YouTube Data API v3 キー            |
| `WIKI_API_BASE_URL` | WIKIWIKI REST API ベース URL (例: `https://api.wikiwiki.jp/サイト名`) |
| `WIKI_PASSWORD`   | WIKIWIKI API トークン               |

### 3. 依存パッケージインストール

```bash
npm install
```

## 使い方

### 通常実行

```bash
npm run update
```

### Dry Run（Wiki を更新しない）

```bash
npm run update:dry
# または
DRY_RUN=true npm run update
```

### オプション環境変数

| 変数名       | デフォルト | 内容                           |
| ------------ | ---------- | ------------------------------ |
| `BATCH_SIZE` | `5`        | 1回に処理するライバー数        |
| `DAYS_BACK`  | `14`       | YouTube から取得する過去日数   |

## WIKIWIKI ページ構造

各ライバーの Wiki ページは以下の見出しを対象に動画を追記する。

| セクション見出し                           | 動画種別         |
| ------------------------------------------ | ---------------- |
| `**ライブ配信（アーカイブ） [#archives]`  | ライブ配信アーカイブ |
| `**投稿動画 [#edited_videos]`              | 通常投稿動画     |
| `***Shorts動画 [#shorts]`                  | Shorts 動画      |

セクションが存在しないページは自動更新をスキップする。

## 注意事項

- WIKIWIKI REST API のエンドポイント仕様は公式ドキュメントに合わせて `src/services/wikiwiki.js` を調整してください。
- Shortsはタグで判定し、180秒以下でタグのない動画は未分類として扱います。必要に応じて `src/services/youtube.js` の `determineVideoType` を調整してください。

## Wiki配信スケジュールと共通起動

[導入・Dry Run・Secrets・有効化・復旧手順](docs/stream-schedule.md)を参照。書き込みはデフォルト無効です。`npm test` / `npm run schedule:demo` は本番APIを使いません。

## 共通10分同期

[PR 1の設計・クォータ・安全制御・段階切替](docs/unified-sync.md)。動画の書込みは既定無効。

## Shorts・投稿動画の分類管理

[Cloudflare管理画面・認証・過去行収集・Wiki反映と復旧手順](docs/video-classifier.md)。
`npm run classifier:smoke` / `npm run test:browser` は本番へ接続せず検証します。
