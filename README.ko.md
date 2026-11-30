# FrilSub

**동영상 자막을 추출하고 확인하세요.**

[English](README.md) · [한국어](README.ko.md) · [日本語](README.ja.md)

FrilSub는 사이트 접근 권한을 허용한 페이지에서 자막 네트워크 응답을 감지하는 Chrome 확장 프로그램입니다. 항목을 선택하면 브라우저에서 자막 텍스트를 추출하며 복사하거나 TXT로 다운로드할 수 있습니다. 원본 다운로드도 유지합니다. 지원하지 않거나 잘못된 형식은 원본만 다운로드할 수 있습니다.

호환성은 사이트의 제공 방식과 브라우저 권한에 따라 다릅니다. ON 스위치로 이번 세션에서 현재 사이트의 감지를 활성화합니다. 교차 출처 자막 서버를 감지하기 위해 필요한 경우 Chrome에서 HTTP 및 HTTPS 전체 사이트 접근을 한 번 요청하며 기존 권한은 재사용합니다. 감지는 명시적으로 활성화한 사이트만 대상으로 합니다. 일부 사이트는 브라우저의 직접 요청을 제한하며 FrilSub는 이러한 제한을 우회하지 않습니다. YouTube timedtext URL은 감지 규칙에 포함되어 있지만, 서비스별 검증 전에는 YouTube 호환성을 보장하지 않습니다.

[지원 자막 감지 형식 및 제한사항](docs/SUBTITLE_FORMATS.md)

## 소스에서 설치

Node.js 22 이상과 pnpm 12.21.0이 필요합니다.

```sh
pnpm install
pnpm dev
```

배포 빌드는 `pnpm build`로 생성합니다. Chrome에서 `chrome://extensions`를 열고 개발자 모드를 켠 다음 **압축해제된 확장 프로그램을 로드합니다**를 선택해 `.output/chrome-mv3`를 지정하세요. `pnpm zip`은 Chrome 웹 스토어 제출용 ZIP을 `.output`에 생성합니다.

## 개발 및 검증

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm zip
```

합성 테스트 페이지는 `tests/fixtures/demo.html`입니다. `python3 -m http.server 4173 --directory tests/fixtures`로 제공한 뒤 `http://localhost:4173/demo.html`을 열고 localhost 접근을 허용한 다음 테스트 동영상을 재생하면 로컬 VTT 요청을 확인할 수 있습니다.

## 개인정보 및 권한

자막 URL과 목록 표시용 최소 정보는 탭별 `chrome.storage.session`에 임시 보관합니다. 자막 응답 내용은 사용자가 선택하거나 다운로드할 때만 요청합니다. Chrome에서 원본 자막 호스트로 직접 요청하며 FrilSub 백엔드, 계정, 분석 또는 추적 기능은 없습니다. 자세한 내용은 [PRIVACY.md](PRIVACY.md)와 [스토어 등록 자료](docs/STORE_LISTING.md)를 참고하세요.

코드와 제출 패키지는 출시 검토를 위해 준비 중이며 Chrome 웹 스토어 승인 또는 게시를 의미하지 않습니다. [출시 체크리스트](docs/RELEASE.md)와 [변경 기록](CHANGELOG.md)을 확인하세요.

기여 방법은 [CONTRIBUTING.md](CONTRIBUTING.md), 보안 제보 방법은 [SECURITY.md](SECURITY.md)에 있습니다. 이슈에 비공개 자막 URL, 토큰, 쿠키 또는 개인정보를 올리지 마세요. [MIT 라이선스](LICENSE)를 적용합니다.
