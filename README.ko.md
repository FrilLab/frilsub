<p align="center">
  <img src="docs/assets/frilsub.svg" alt="FrilSub" width="240" />
</p>

<h1 align="center">FrilSub</h1>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/frilsub/nnakjafaekccmdndoalljpedkmcmkhfe">Chrome 웹 스토어에서 설치</a>
</p>

<p align="center"><strong>동영상 자막을 감지하고 추출하며 편집하세요.</strong></p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.ko.md">한국어</a> · <a href="README.ja.md">日本語</a>
</p>

FrilSub는 웹 동영상의 자막을 편리하게 다루는 가벼운 Chrome 확장 프로그램입니다. 활성화한 사이트에서 여러 자막 리소스를 감지하고 브라우저 안에서 텍스트를 추출하여 회원가입이나 별도 서버 없이 복사하고 다운로드할 수 있습니다.

<p align="center">
  <img src="docs/assets/project.gif" alt="FrilSub 사용 예시" width="720" />
</p>

## 주요 기능

- 명시적으로 활성화한 사이트의 자막 요청 자동 감지
- 탭별 자막 목록 및 아이콘 배지 개수 관리
- 자막 텍스트 추출, 편집, 복사 및 편집된 TXT·변경되지 않은 원본 파일 다운로드
- 감지가 OFF인 상태에서도 텍스트 입력 및 붙여넣기, 브라우저 세션 동안 수동 입력 내용 유지
- 한국어, 영어, 일본어 및 시스템 라이트·다크 테마 지원

[지원 자막 형식 및 제한사항](docs/SUBTITLE_FORMATS.md)

## 사용 방법

1. 동영상 페이지에서 FrilSub를 열고 감지를 ON으로 전환합니다.
2. Chrome에서 사이트 접근 권한을 요청하면 허용합니다.
3. 자막을 켜고 동영상을 재생하거나 페이지를 새로고침합니다. 자막 언어를 바꾸면 다른 자막 리소스도 감지될 수 있습니다.
4. 감지된 항목을 선택해 텍스트를 확인하고 편집합니다. 복사 버튼이나 TXT·원본 다운로드 버튼을 이용하세요.

FrilSub는 플레이어에 표시된 모든 자막 트랙이 아니라 실제 네트워크 요청을 감지합니다. 호환성은 사이트 제공 방식과 Chrome 권한에 따라 달라집니다. 접근이 제한된 콘텐츠, 지원하지 않는 형식, 영상에 내장된 자막은 추출되지 않을 수 있으며 접근 제한을 우회하지 않습니다.

## 소스에서 설치

Node.js 22 이상과 pnpm 12.21.0이 필요합니다.

```sh
pnpm install
pnpm dev
```

배포 빌드는 `pnpm build`로 생성합니다. Chrome의 `chrome://extensions`에서 개발자 모드를 켜고 **압축해제된 확장 프로그램을 로드합니다**를 선택하여 `.output/chrome-mv3`를 지정하세요. `pnpm zip`은 Chrome 웹 스토어 제출용 ZIP을 `.output`에 생성합니다.

## 개인정보 보호

새 브라우저 세션에서는 감지가 OFF로 시작합니다. 알 수 없는 교차 출처 자막 서버를 위해 ON에서 선택적 HTTP/HTTPS 사이트 접근 권한을 요청하지만, 실제 자막 후보 감지는 명시적으로 활성화한 Origin(출처)에 한정됩니다. 자막 메타데이터와 수동 입력 텍스트는 브라우저 세션에 보관하며 자막 본문은 선택 또는 다운로드 시 원본 호스트에서 직접 가져옵니다. 자막 편집 내용은 현재 선택 상태에서만 유지됩니다. 회원가입, 백엔드, 분석 및 추적 기능은 없습니다.

[개인정보처리방침](PRIVACY.md)과 [권한 사용 근거](docs/STORE_LISTING.md)를 참고하세요.

## 개발 및 검증

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm zip
```

`python3 -m http.server 4173 --directory tests/fixtures`로 테스트 페이지를 제공하고 `http://localhost:4173/demo.html`을 열어 localhost에서 FrilSub를 활성화한 뒤 동영상을 재생하면 로컬 VTT 요청을 테스트할 수 있습니다.

## 프로젝트

현재 버전: **1.0.2**. [변경 기록](CHANGELOG.md)과 [출시 체크리스트](docs/RELEASE.md)를 참고하세요.

[기여 방법](CONTRIBUTING.md) · [보안 제보](SECURITY.md) · [이슈](https://github.com/FrilLab/frilsub/issues) · [FrilLab](https://frillab.com)

이슈에 비공개 자막 URL, 토큰, 쿠키 또는 개인정보를 올리지 마세요.

[MIT 라이선스](LICENSE)
