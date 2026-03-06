# CLAUDE.md — 占星新聞（sensei-shinbun）

## プロジェクト概要
毎朝AIが生成する、新聞形式のパーソナライズ占いサービス。
入力情報（生年月日・MBTI・血液型・エリア・気分など）をもとにAIが生成する、その人だけの星読み。

## 技術スタック
- フロントエンド: シングルHTML（GitHub Pages）
- バックエンド: Cloudflare Worker（workers/astro.js）
- AI: Claude API（claude-haiku-4-5-20251001）
- キャッシュ: Cloudflare KV
- 天気: OpenWeatherMap API

## ファイル構成
```
/
├── index.html            # オンボーディング → 紙面表示（シングルページ）
├── assets/
│   └── mascot.png        # マスコットキャラクター
├── manifest.json         # PWA設定
├── sw.js                 # Service Worker
├── workers/
│   └── astro.js          # Cloudflare Worker
├── wrangler.toml         # Cloudflare設定
├── CLAUDE.md             # 本ファイル
└── OSEISHIN_SPEC.md      # 仕様書
```

## デザイン仕様
- カラー: ダーク背景（#080810）にバイオレット・ピンク・シアンのアクセント
- フォント: DM Serif Display / Syne / Noto Serif JP / Noto Sans JP
- レイアウト: モバイルファースト、最大幅640px
- 詳細は `OSEISHIN_SPEC.md` を参照

## Worker API
- エンドポイント: `POST /api/horoscope`
- KVキャッシュキー: `{sign}:{date}:{mbti}:{blood}`
- 環境変数: ANTHROPIC_API_KEY, OPENWEATHER_API_KEY（Cloudflareダッシュボードで設定）

## デプロイ
- フロント: GitHub Pagesで配信（mainブランチpushで自動デプロイ）
- Worker: `cd workers && npx wrangler deploy`

## セキュリティ
- ユーザー入力はlocalStorageにのみ保存（サーバー送信なし）
- APIキーはCloudflare環境変数で管理
- Claude API送信時は個人特定不可の形式に変換
