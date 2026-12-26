<p align="center">
  <img src="docs/assets/frilsub.svg" alt="FrilSub" width="240" />
</p>

<h1 align="center">FrilSub</h1>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/frilsub/nnakjafaekccmdndoalljpedkmcmkhfe">Chrome 웹 스토어에서 설치</a>
</p>

<p align="center"><strong>기기 내에서 동작하는 로컬 우선 웹 동영상 자막 다운로더·생성기·편집기·번역기.</strong></p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.ko.md">한국어</a> · <a href="README.ja.md">日本語</a>
</p>

FrilSub는 계정, 백엔드, 텔레메트리, 유료 AI API 없이 사용자의 기기 안에서 웹 동영상 자막을 다루는 오픈소스 Chrome 확장 프로그램입니다.

> **릴리스 상태:** 현재 Chrome 웹 스토어에 게시된 버전은 **1.0.2**(자막 감지·추출·편집·복사·TXT 및 원본 다운로드)입니다. 이 저장소는 최종 QA(#75)와 관리자 승인(#85)을 앞두고 있는 **2.0.0 릴리스 후보**(로컬 음성 인식, 로컬 번역, 플로팅 오버레이, 자막 내보내기)를 준비 중입니다.

<p align="center">
  <img src="docs/assets/v2-popup-main.png" alt="FrilSub 팝업 화면" width="320" />
  &nbsp;&nbsp;
  <img src="docs/assets/v2-popup-settings.png" alt="FrilSub 설정 화면" width="320" />
</p>

## 사용 흐름

1. 지원하는 웹 동영상을 엽니다.
2. 해당 사이트에서 FrilSub를 **ON**으로 전환합니다.
3. 팝업 상단의 자막 아이콘(**자막 생성**)을 클릭합니다.
4. 지원되는 환경에서 자동 번역 자막을 시청하며, 번역 아이콘으로 원문과 번역문을 전환합니다.
5. 필요 시 텍스트나 타임스탬프를 편집·복사하거나 TXT, SRT, VTT 또는 변경되지 않은 원본 자막 파일로 다운로드합니다.

## 주요 기능

- **기존 자막 감지:** 활성화한 사이트의 네이티브 `<track>` 자막과 자막 요청을 감지하며 원본 파일은 바이트 그대로 다운로드합니다.
- **직접 오디오 수집:** 허용된 MP4, WebM, MOV, MKV, 단독 오디오, 페이지 메모리 Blob 미디어, 암호화되지 않은 HLS/DASH VOD를 구간 단위로 직접 읽어 재생 시간보다 빠르게 자막을 생성합니다.
- **선택 탭 소리 듣기 폴백:** 자막이나 읽을 수 있는 미디어 파일이 없는 동영상(지원되는 생방송 포함)은 재생 중인 해당 탭 하나의 소리를 들어 로컬에서 자막을 생성합니다(생방송은 회당 최대 2시간, 활성 상태 표시 및 중지 버튼 제공).
- **로컬 음성 인식 및 번역:** 다국어 Whisper Base Q8을 기기 내(WebGPU 또는 WASM)에서 실행하고, 지원되는 환경에서는 Chrome 내장 Translator API로 로컬 번역합니다.
- **전체화면 자막 오버레이:** 이동·크기 조절이 가능한 자막 패널을 동영상 재생과 동기화하며, 전체화면 요소·프레임 및 `<video>` 자체 전체화면(네이티브 트랙 폴백)을 지원합니다.
- **통합 언어 설정:** 한 줄 `[원본] → [대상]` 선택기로 준비된 로컬 모델을 자동 적용하며, 설정에서 기본 언어 정책을 지정할 수 있습니다. 원하는 언어쌍의 번역 모델이 준비됐는지, 다운로드할 수 있는지, 지원되지 않는지도 설정에서 확인합니다.
- **앱 표시 언어:** 설정에서 시스템(Chrome 표시 언어), 영어, 일본어, 한국어를 선택하며 자막 번역 언어와 별도로 저장합니다.
- **자막 내보내기:** 현재 생성된 원문 또는 번역 자막만 TXT, SRT, VTT로 즉시 저장합니다(시간 형식에는 유효한 타임스탬프 필요). 미완성 범위는 표시하며, 저장 때문에 추가 처리를 시작하지 않습니다.
- **로컬 모델 관리:** 설정에서 음성 모델 설치 상태·용량 확인 및 삭제, Chrome 번역 언어 쌍 사전 준비를 지원합니다.
- **오프라인 세션 메모:** 사이트 감지가 OFF여도 붙여넣은 텍스트를 편집·복사·번역할 수 있습니다. Shift + Enter로 원문과 번역문을 오가며, 단축키는 설정에서 바꾸거나 끌 수 있습니다.
- **다국어 및 테마:** 한국어, 영어, 일본어 및 시스템 라이트·다크 테마를 지원합니다.

[지원 자막 형식 및 제한사항](docs/SUBTITLE_FORMATS.md)

## 호환성 및 제한사항

| 기능 | 요구사항 및 동작 |
| --- | --- |
| 확장 설치 및 1.0.2 다운로더·편집기 | Chrome **102+** 지원(최소 버전 유지). 최신 AI API가 없는 환경에서도 기존 감지·미리보기·편집·복사·TXT·원본 다운로드가 그대로 동작합니다. |
| 백그라운드 작업 호스트 | Chrome **116+**에서는 오프스크린 문서(`offscreen` 권한, 별도 탭 없음)로 실행되며 Chrome **102–115**에서는 백그라운드 확장 탭(`runner.html`)으로 폴백합니다. |
| 로컬 음성 인식 (Whisper Base Q8) | 최초 사용 시 명시적 동작으로 약 76 MiB 모델 다운로드(SHA-256 무결성 검증)가 필요합니다. WebGPU 가속을 우선 사용하며 멀티/싱글 스레드 WASM으로 폴백합니다. Chrome 102–105에서는 최대 50 MiB 파일만 직접 디코딩합니다. |
| 로컬 번역 | 브라우저·기기·언어 쌍이 지원하는 경우 Chrome 내장 Translator API를 사용합니다. 번역 모델은 Chrome이 기기 내에서 관리하며 최초 다운로드 시 사용자 활성화가 필요합니다. |

**주요 제한사항:**

- **모든 사이트·완벽한 정확도 미보장:** 사이트 제공 방식과 권한에 따라 지원 여부가 달라지며, 생성 자막의 정확도와 타임스탬프는 근사치입니다.
- **DRM 및 암호화 미디어 거부:** DRM 보호 동영상 및 암호화된 HLS/DASH 스트림은 직접 읽기와 탭 듣기 모두 거부하며 접근 제한을 우회하지 않습니다.
- **선택 탭 듣기 제약:** 음소거가 아닌 재생 중에만 실시간 속도로 동작하며 수 초의 지연이 발생하고, 재생된 구간만 자막이 생성됩니다(생방송 최대 2시간).

## 소스에서 설치

Node.js 22 이상과 pnpm 12.21.0이 필요합니다.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

배포 빌드는 `pnpm build`로 생성한 뒤 Chrome의 `chrome://extensions`에서 개발자 모드를 켜고 **압축해제된 확장 프로그램을 로드합니다**에서 `.output/chrome-mv3`를 선택하세요. `pnpm zip`은 스토어 제출용 ZIP을 `.output`에 생성합니다.

## 개인정보 보호

새 브라우저 세션에서는 감지가 **OFF**로 시작합니다. 오디오와 자막은 사용자의 기기에만 머무르며 계정, 백엔드, 텔레메트리, 원격 AI 추론 API를 사용하지 않습니다. 원본 오디오는 저장되지 않으며 탭 자막·내보내기 세션 상태는 페이지 이동, OFF, 권한 회수, 탭 닫기 시 삭제됩니다. 사용자가 설정한 언어 기본값, 패널 위치·크기, 사용자가 다운로드한 음성 모델 파일은 변경·삭제 전까지 로컬에 보관됩니다.

[개인정보처리방침](PRIVACY.md)과 [Chrome 웹 스토어 권한 사용 근거](docs/STORE_LISTING.md)를 참고하세요.

## 개발 및 검증

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm zip
```

## 프로젝트

현재 Chrome 웹 스토어 게시 버전: **1.0.2** (2.0.0 릴리스 후보 준비 중). [CHANGELOG.md](CHANGELOG.md), [docs/RELEASE.md](docs/RELEASE.md), [public/THIRD_PARTY_NOTICES.txt](public/THIRD_PARTY_NOTICES.txt)를 참고하세요.

[기여 방법](CONTRIBUTING.md) · [보안 제보](SECURITY.md) · [이슈](https://github.com/FrilLab/frilsub/issues) · [FrilLab](https://frillab.com)

이슈에 비공개 자막 URL, 토큰, 쿠키 또는 개인정보를 올리지 마세요.

[MIT 라이선스](LICENSE)
