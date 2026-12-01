<p align="center">
  <img src="docs/assets/frilsub.svg" alt="FrilSub" width="240" />
</p>

<h1 align="center">FrilSub</h1>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/frilsub/nnakjafaekccmdndoalljpedkmcmkhfe">Chrome ウェブストアからインストール</a>
</p>

<p align="center"><strong>動画の字幕を検出・抽出・編集。</strong></p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.ko.md">한국어</a> · <a href="README.ja.md">日本語</a>
</p>

FrilSub は、ウェブ動画の字幕を扱うための軽量な Chrome 拡張機能です。有効にしたサイトの複数の字幕リソースを検出し、ブラウザー内でテキストを抽出して、アカウント登録やバックエンドなしでコピー・ダウンロードできます。

<p align="center">
  <img src="docs/assets/project.gif" alt="FrilSub の使用例" width="720" />
</p>

## 主な機能

- 明示的に有効にしたサイトの字幕リクエストを自動検出
- タブごとに字幕一覧とバッジの件数を管理
- 字幕テキストの抽出・編集・コピー、編集済み TXT と変更されていない元ファイルのダウンロード
- 検出がオフでもテキストの入力・貼り付けが可能。手入力したテキストはブラウザーのセッション中に保持
- 日本語・英語・韓国語とシステムのライト／ダークテーマに対応

[対応字幕形式と制限](docs/SUBTITLE_FORMATS.md)

## 使い方

1. 動画ページで FrilSub を開き、検出をオンにします。
2. Chrome からサイトへのアクセス許可を求められた場合は許可します。
3. 字幕を有効にして動画を再生するか、ページを再読み込みします。字幕言語を切り替えると別の字幕リソースが検出される場合があります。
4. 検出された項目を選び、テキストを確認・編集します。コピーボタン、TXT または元ファイルのダウンロードボタンを利用してください。

FrilSub はプレーヤーが提示するすべての字幕トラックではなく、実際のネットワークリクエストを検出します。互換性はサイトの配信方式と Chrome の権限によって異なります。アクセス制限のあるコンテンツ、未対応形式、動画に埋め込まれた字幕は抽出できない場合があります。アクセス制限を回避する機能はありません。

## ソースからインストール

Node.js 22 以上と pnpm 12.21.0 が必要です。

```sh
pnpm install
pnpm dev
```

本番ビルドには `pnpm build` を実行します。Chrome の `chrome://extensions` でデベロッパーモードを有効にし、**パッケージ化されていない拡張機能を読み込む** を選んで `.output/chrome-mv3` を指定してください。`pnpm zip` は Chrome ウェブストア提出用 ZIP を `.output` に作成します。

## プライバシー

新しいブラウザーセッションでは検出はオフになります。クロスオリジンの字幕サーバーのため、オンにしたときに任意の HTTP/HTTPS ホストアクセスを要求しますが、字幕候補の検出は明示的に有効にしたオリジンに限られます。字幕のメタデータと手入力テキストはブラウザーのセッション内に保持し、字幕本文は選択またはダウンロード時に元のホストから直接取得します。字幕の編集内容は現在の選択中のみ保持されます。アカウント、バックエンド、分析、追跡機能はありません。

[プライバシーポリシー](PRIVACY.md)と[権限の利用理由](docs/STORE_LISTING.md)を参照してください。

## 開発と検証

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm zip
```

`python3 -m http.server 4173 --directory tests/fixtures` でテストページを配信し、`http://localhost:4173/demo.html` を開いて localhost で FrilSub を有効にし、動画を再生してローカル VTT リクエストを確認できます。

## プロジェクト

現在のバージョン：**1.0.2**。[変更履歴](CHANGELOG.md)と[リリースチェックリスト](docs/RELEASE.md)を参照してください。

[貢献方法](CONTRIBUTING.md) · [セキュリティ](SECURITY.md) · [Issue](https://github.com/FrilLab/frilsub/issues) · [FrilLab](https://frillab.com)

非公開の字幕 URL、トークン、Cookie、個人情報を Issue に投稿しないでください。

[MIT ライセンス](LICENSE)
