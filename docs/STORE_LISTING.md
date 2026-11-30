# Chrome Web Store listing materials

## English

- Name: FrilSub
- Short description (under 132 characters): Automatically detect, extract, and view subtitles from web videos.
- Detailed description: FrilSub detects likely subtitle requests from sites you authorize. Select a detected item to view, edit and copy locally extracted subtitle text, download TXT, or download the original file. Subtitle data is fetched only after your action and stays in your browser. The ON switch requests optional HTTP and HTTPS host access for cross-origin subtitle servers once, if not already granted. Detection is limited to sites explicitly turned on during the session. No translation, video downloads, accounts, analytics or backend are provided. Detection depends on the site's delivery method and Chrome site access; not every site is supported.
- Single purpose: Detect subtitle responses on a user-authorized page and provide local preview, copy and original download.

## 한국어

- 이름: FrilSub
- 간단한 설명: 웹 동영상의 자막을 자동으로 감지하고 추출하여 확인합니다.
- 상세 설명: 접근을 허용한 웹사이트의 자막 요청을 감지합니다. 항목을 선택해 추출한 자막 텍스트를 확인하고 편집 및 복사하거나 TXT 또는 원본 파일을 다운로드할 수 있습니다. 사용자가 동작을 선택한 경우에만 자막을 가져오며 브라우저 안에서 처리합니다. ON 스위치는 교차 출처 자막 서버를 위해 필요한 경우 HTTP 및 HTTPS 사이트 전체 접근을 한 번 요청합니다. 실제 감지는 세션에서 ON으로 활성화한 사이트만 대상으로 합니다. 번역, 영상 다운로드, 계정, 분석 또는 백엔드는 제공하지 않습니다. 감지 여부는 사이트 제공 방식과 Chrome 사이트 권한에 따라 달라지며 모든 사이트를 지원하지 않습니다.
- 단일 목적: 사용자가 허용한 페이지에서 자막 응답을 감지하고 로컬 미리보기, 복사 및 원본 다운로드를 제공합니다.

## 日本語

- 名前: FrilSub
- 短い説明: ウェブ動画の字幕を自動検出、抽出して表示します。
- 詳細説明: アクセスを許可したサイトの字幕リクエストを検出します。項目を選択すると抽出した字幕テキストを表示、編集、コピーし、TXT または元ファイルをダウンロードできます。字幕データの取得はユーザー操作後に限り、ブラウザー内で処理します。ON スイッチはクロスオリジン字幕サーバーのため必要な場合に HTTP および HTTPS 全サイトへのアクセスを一度要求します。検出はセッション中にオンにしたサイトに限ります。翻訳、動画ダウンロード、アカウント、分析、バックエンドは提供しません。検出可否はサイトの配信方式と Chrome のサイトアクセス権限によって異なり、すべてのサイトに対応するものではありません。
- 単一の目的: ユーザーが許可したページで字幕レスポンスを検出し、ローカルでの表示、コピー、元データのダウンロードを提供します。

## Permission justifications

| Permission | Why it is used |
| --- | --- |
| Optional `webRequest` (requested with host access on ON) | Read authorized request URLs and response Content-Type headers to identify likely subtitle resources. It does not expose or collect response bodies. |
| `storage` | Keep the ON/OFF state, enabled-site list, manually entered text and tab-keyed subtitle metadata in `storage.session` only. |
| `activeTab` | Temporarily read the active page URL on explicit popup invocation to identify the site enabled by the ON switch; the broader tabs permission is not used. |
| Optional `http://*/*` and `https://*/*` host access | Request both optional host patterns and webRequest together only on ON when missing, so the extension can observe cross-origin subtitle requests before their destination host is known. This broad access is never required at installation. Capture is OFF by default each browser session and limited to explicitly enabled sites with matching page/initiator origins. Other sites are ignored even with broad permission. |

No downloads or clipboard permission is requested. Download uses a Blob URL and anchor; clipboard access follows a user click. No external server, analytics or tracking destination is used. The only content request goes to the selected subtitle URL.

## Screenshots and assets

Capture screenshots from the actual packaged extension only after completing `docs/RELEASE.md`'s browser checklist. Save Chrome Web Store screenshots (1280×800 or 640×400) under `docs/store/` and make sure they show the real popup with synthetic, non-sensitive subtitle data. No screenshots are claimed as verified until they are captured from a running extension.

Icons: `public/icon/{16,32,48,128}.png`. Privacy policy source: `PRIVACY.md`; publish it at a stable public URL before submitting the privacy form.
