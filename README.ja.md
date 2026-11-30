# FrilSub

**動画の字幕を抽出して確認する。**

[English](README.md) · [한국어](README.ko.md) · [日本語](README.ja.md)

FrilSub は、サイトアクセスを許可したページで字幕のネットワークリクエストを検出する Chrome 拡張機能です。検出項目を選ぶと、ブラウザー内で字幕テキストを抽出し、コピーまたは TXT としてダウンロードできます。元ファイルもダウンロードできます。未対応または不正な形式では元ファイルのみ利用できます。

互換性はサイトの配信方式とブラウザー権限によって異なります。ON スイッチで現在のサイトの検出を有効にします。クロスオリジン字幕サーバーのため必要に応じて Chrome が HTTP および HTTPS 全サイトへのアクセスを一度要求し、既存の許可は再利用します。検出は明示的に有効にしたサイトに限ります。サイトによってはブラウザーからの直接リクエストが制限されます。FrilSub はその制限を回避しません。YouTube timedtext URL は検出規則に含まれますが、サービスごとの検証前に YouTube 対応を保証しません。

[字幕検出形式と制限](docs/SUBTITLE_FORMATS.md)

## ソースからインストール

Node.js 22 以上と pnpm 12.21.0 が必要です。

```sh
pnpm install
pnpm dev
```

本番ビルドには `pnpm build` を実行します。Chrome で `chrome://extensions` を開き、デベロッパーモードを有効にして **パッケージ化されていない拡張機能を読み込む** を選び、`.output/chrome-mv3` を指定します。`pnpm zip` は Chrome ウェブストア提出用 ZIP を `.output` に作成します。

## 開発と検証

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm zip
```

合成テストページは `tests/fixtures/demo.html` です。`python3 -m http.server 4173 --directory tests/fixtures` で配信し、`http://localhost:4173/demo.html` を開いて localhost へのアクセスを許可し、テスト動画を再生するとローカル VTT リクエストを確認できます。

## プライバシーと権限

字幕 URL と一覧表示に必要な最小限の情報を、タブごとに `chrome.storage.session` へ一時保存します。字幕の内容はユーザーが選択またはダウンロードしたときだけ取得します。Chrome から元の字幕ホストへ直接リクエストし、FrilSub のバックエンド、アカウント、分析、追跡機能はありません。[PRIVACY.md](PRIVACY.md) と[ストア掲載資料](docs/STORE_LISTING.md)を参照してください。

コードと提出用パッケージはリリース審査の準備中です。Chrome ウェブストアでの承認・公開を意味しません。[リリースチェックリスト](docs/RELEASE.md)と[変更履歴](CHANGELOG.md)を確認してください。

貢献方法は [CONTRIBUTING.md](CONTRIBUTING.md)、脆弱性報告は [SECURITY.md](SECURITY.md) を参照してください。非公開の字幕 URL、トークン、Cookie、個人情報を Issue に投稿しないでください。[MIT ライセンス](LICENSE)を適用します。
