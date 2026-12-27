# Chrome Web Store listing materials

> **Publication status:** The currently published Chrome Web Store version is **1.0.2** (subtitle extraction, editing, copy, TXT export, and unchanged original download). The **1.1.0 candidate** copy below reflects the v1.1.0 feature set and must only be published to the Chrome Web Store after [#75](https://github.com/FrilLab/frilsub/issues/75) passes and a maintainer approves the exact 1.1.0 package in [#85](https://github.com/FrilLab/frilsub/issues/85).

Store URL: https://chromewebstore.google.com/detail/frilsub/nnakjafaekccmdndoalljpedkmcmkhfe

Keep the recognizable extension name, single purpose (video subtitles and their language content), and natural localized descriptions. Do not append keyword lists, promotional superlatives, or unsupported compatibility claims.

## English (1.1.0 candidate)

- Name: FrilSub - Subtitle Downloader
- Short description: Extract, generate, edit, translate, copy, and download web video subtitles locally. Open source, no account required.
- Single purpose: Detect, generate, translate, display, edit, and export subtitles for web videos on user-enabled sites locally on the device.

### Detailed description

Work with video subtitles for language study, lectures, or research directly on your device. FrilSub is an open-source Chrome extension for detecting, generating, translating, editing, and exporting web video subtitles without an account or paid AI API.

Features:
- Detect available caption tracks and subtitle requests on sites you turn ON, read a player's captions when they are only turned off where possible, and download unchanged original subtitle files.
- Generate subtitles locally on your device using Whisper speech recognition for authorized recorded videos without captions (or by listening to the selected tab when no readable media file is exposed, including supported live broadcasts).
- Translate existing or generated subtitles locally with Chrome's built-in Translator API where supported.
- Watch original or translated subtitles in a movable, resizable floating overlay synchronized to playback, including fullscreen.
- Edit subtitle text and timestamps, copy text, or export available subtitles as TXT, SRT, and VTT files.
- Manage the local speech model and language preferences in Settings, and use the offline text editor even when site detection is OFF.
- English, Korean, and Japanese interfaces with light and dark themes.

How to use:
1. Open a supported video and turn FrilSub ON for the site.
2. Click the header captions icon (Generate subtitles) to load existing captions, read authorized audio, or listen to the tab if needed.
3. Watch translated subtitles in the floating overlay, switch languages from the toolbar, or edit and export TXT, SRT, VTT, or original files.

Privacy: Audio and subtitles stay on your device. No account, backend, telemetry, or remote AI inference service is used. Detection starts OFF in every browser session. Raw audio is never saved, and tab subtitle data clears on navigation, OFF, permission revocation, or tab closure. The first local speech generation downloads a ~76 MiB speech model after explicit confirmation, and Chrome manages its own local translation packs.

Compatibility: Core subtitle detection and editing work on Chrome 102+. Background offscreen processing requires Chrome 116+. Local translation depends on Chrome version, device support, and language-pair availability. DRM-protected media and encrypted streams are not supported. Not every website or format is supported, and generated transcripts and timestamps are approximate.

Source code: https://github.com/FrilLab/frilsub

## 한국어 (1.1.0 후보)

- 이름: FrilSub - 동영상 자막 추출 및 다운로드
- 간단한 설명: 웹 동영상 자막을 기기 내에서 추출·생성·편집·번역·복사 및 다운로드하세요. 계정이 필요 없는 오픈소스 도구입니다.
- 단일 목적: 사용자가 활성화한 사이트에서 웹 동영상 자막을 감지·생성·번역·표시·편집 및 내보내기합니다.

### 상세 설명

외국어 학습, 강의 정리, 자료 조사에 필요한 웹 동영상 자막을 기기 내에서 직접 다루어 보세요. FrilSub는 계정이나 유료 AI API 없이 자막을 감지, 생성, 번역, 편집하고 내보낼 수 있는 오픈소스 Chrome 확장 프로그램입니다.

주요 기능:
- 활성화한 사이트에서 기존 자막과 자막 요청을 감지하고, 플레이어의 자막이 꺼져 있기만 하면 가능한 경우 읽어 오며, 변경되지 않은 원본 파일을 그대로 다운로드합니다.
- 자막이 없는 녹화 동영상에서 로컬 Whisper 음성 인식으로 자막을 생성합니다(읽을 수 있는 오디오 파일이 없을 때는 지원하는 생방송을 포함해 선택한 탭 하나의 소리를 들어 생성할 수 있습니다).
- 지원하는 환경에서 Chrome 내장 번역 API로 기존 자막과 생성 자막을 기기 내에서 번역합니다.
- 이동·크기 조절이 가능한 플로팅 자막 오버레이로 전체화면을 포함해 재생 위치에 맞춘 원문·번역 자막을 시청합니다.
- 자막 텍스트와 타임스탬프를 편집·복사하거나 현재 이용 가능한 자막을 TXT, SRT, VTT 파일로 저장합니다.
- 설정에서 로컬 음성 모델과 언어 기본값을 관리하고, 감지가 OFF여도 로컬 텍스트 편집기를 사용할 수 있습니다.
- 한국어, 영어, 일본어 및 라이트·다크 테마를 지원합니다.

사용 방법:
1. 지원하는 동영상 페이지에서 FrilSub를 켜고(ON) 사이트를 활성화합니다.
2. 팝업 상단의 자막 아이콘을 클릭해 기존 자막을 불러오거나 허용된 오디오·탭 소리로 자막을 만듭니다.
3. 플로팅 오버레이로 번역 자막을 시청하고, 필요 시 언어를 바꾸거나 편집 후 TXT, SRT, VTT 또는 원본 파일로 저장합니다.

개인정보 보호: 오디오와 자막은 사용자의 기기에만 남습니다. 계정, 백엔드, 텔레메트리, 외부 AI 추론 서비스는 사용하지 않습니다. 새 브라우저 세션에서는 감지가 OFF로 시작합니다. 원본 오디오는 저장되지 않으며 탭 자막 데이터는 이동·OFF·권한 회수·탭 닫기 시 삭제됩니다. 최초 로컬 음성 인식 시 명시적 확인 후 약 76 MiB 음성 모델을 내려받으며 번역 모델은 Chrome이 기기 내에서 관리합니다.

호환성: 기본 자막 감지·편집은 Chrome 102 이상에서 동작합니다. 오프스크린 처리는 Chrome 116 이상이 필요합니다. 로컬 번역은 Chrome 버전, 기기 및 언어 쌍 지원 여부에 따라 달라집니다. DRM 보호 동영상과 암호화 스트림은 지원하지 않으며 모든 사이트나 완벽한 정확도를 보장하지 않습니다.

소스 코드: https://github.com/FrilLab/frilsub

## 日本語 (1.1.0 候補)

- 名前: FrilSub - 字幕ダウンローダー
- 短い説明: ウェブ動画の字幕を端末内で抽出・生成・編集・翻訳・コピー・保存。アカウント不要のオープンソース拡張機能です。
- 単一の目的: ユーザーが有効にしたサイトでウェブ動画の字幕を検出・生成・翻訳・表示・編集・エクスポートします。

### 詳細説明

語学学習や講義ノート、資料整理に必要なウェブ動画の字幕を端末内で扱えます。FrilSub は、アカウント登録や有料 AI API なしで字幕の検出・生成・翻訳・編集・エクスポートができるオープンソースの Chrome 拡張機能です。

主な機能:
- 有効にしたサイトで既存の字幕トラックや字幕リクエストを検出し、プレーヤーの字幕がオフになっているだけの場合は可能な範囲で読み取り、変更されていない元の字幕ファイルをダウンロードします。
- 字幕のない録画動画からローカル Whisper 音声認識で字幕を生成します（直接読める音声がない場合は、対応するライブ配信を含め選択したタブの音声を聞き取って生成できます）。
- 対応環境では Chrome 組み込みの Translator API を使い、既存・生成字幕を端末内でローカル翻訳します。
- 移動・リサイズ可能なフローティング字幕オーバーレイで、フルスクリーンを含めて再生位置に同期した原文・翻訳字幕を表示します。
- テキストやタイムスタンプの編集・コピー、利用可能な字幕の TXT・SRT・VTT エクスポートに対応しています。
- 設定画面でローカル音声モデルと言語設定を管理でき、検出が OFF でもローカルテキストエディターを利用できます。
- 日本語・英語・韓国語とライト／ダークテーマに対応しています。

使い方:
1. 対応する動画ページで FrilSub を ON にします。
2. ヘッダーの字幕アイコン（「字幕を生成」）をクリックして既存の字幕、許可された音声、またはタブの音声から字幕を取得します。
3. フローティングオーバーレイで翻訳字幕を視聴し、必要に応じて言語切り替えや編集・エクスポートを行います。

プライバシー: 音声と字幕は端末内に留まります。アカウント・バックエンド・テレメトリ・外部 AI 推論サービスは使用しません。新しいブラウザーセッションでは検出は OFF で開始します。生音声は保存されず、タブの字幕データはページ移動・OFF・権限削除・タブを閉じる操作で消去されます。初回のローカル音声認識では明示的な確認のうえ約 76 MiB の音声モデルをダウンロードし、翻訳モデルは Chrome が端末内で管理します。

互換性: 基本的な字幕検出・編集は Chrome 102 以上で動作します。オフスクリーン処理には Chrome 116 以上が必要です。ローカル翻訳は Chrome のバージョン、端末、言語ペアの対応状況に依存します。DRM 保護メディアや暗号化ストリームには非対応です。すべてのサイトや完全な精度を保証するものではありません。

ソースコード: https://github.com/FrilLab/frilsub

## Permission justifications

| Permission | Type | Why it is used |
| --- | --- | --- |
| `storage` | Required | Keeps tab-isolated detection/subtitle/export state in `storage.session` and user language and floating-panel geometry preferences in `storage.local`. |
| `activeTab` | Required | Temporarily reads the active tab URL on popup open to identify the site enabled with the ON switch without requesting `tabs`. |
| `offscreen` | Required | Runs local speech recognition and translation inside a hidden extension document on Chrome 116+ so no background tab needs to be opened. Grants no access to websites, microphone, or screen. |
| `webRequest` | Optional | Requested with HTTP/HTTPS host access on ON to inspect request URLs and response `Content-Type` headers for subtitle/media candidates (never reads response bodies). |
| `scripting` | Optional | Requested when generating subtitles or opening the overlay to inspect authorized video players, turn on a selected player's own captions for a moment to read them, sync playback time, and render the floating subtitle panel. |
| `tabCapture` | Optional | Requested during a user-initiated Generate subtitles action when tab listening may be needed, before source discovery finishes, to preserve Chrome's user-activation requirement. Capture itself starts only when needed, on that selected tab, with visible status and a way to stop. |
| `http://*/*`, `https://*/*` | Optional host access | Requested on ON so cross-origin subtitle and recorded-media servers can be detected and fetched after explicit user action. Monitoring remains limited to explicitly enabled site origins. |

No `downloads`, `clipboardWrite`, `clipboardRead`, `tabs`, microphone, or screen-capture permission is requested. Downloads use local Blob URLs and anchor clicks; clipboard writes occur only on explicit user click.

## Screenshots and assets

Real UI screenshots captured from a 1.1.0 build in Chrome 159 on 2026-12-27 are stored at `docs/assets/popup-main.png` and `docs/assets/popup-settings.png`. Full 1280×800 Chrome Web Store gallery graphics should be finalized from the exact approved 1.1.0 ZIP before store submission.

Icons: `public/icon/{16,32,48,128}.png`. Privacy policy source: `PRIVACY.md`.
