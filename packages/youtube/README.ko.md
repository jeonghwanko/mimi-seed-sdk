# @yoonion/mimi-seed-youtube

[English](README.md)

```sh
npx @yoonion/mimi-seed-youtube
```

Node.js 22 이상과 최신 브라우저에서 실행하는 독립 로컬 앱입니다. 저장소 루트에서 `npm start --prefix packages/youtube`를 실행하세요. 전역 설치는 `npm install -g ./packages/youtube`로 하고 이후 `mimi-seed-youtube`로 엽니다. `--no-open`은 주소만 출력하고 `--port=47832`는 포트를 변경합니다. Ctrl+C로 종료합니다.

브라우저 언어가 한국어이면 한국어로, 그 외에는 영어로 시작합니다. 상단에서 **한국어**와 **English**를 바꾸면 새로고침하거나 다시 연결할 필요가 없습니다. 브라우저 저장소를 사용할 수 있으면 해당 로컬 주소에 언어 선택만 저장합니다. 초안 문구와 영상의 제목·음성 언어 설정은 그대로 유지됩니다. Google 로그인과 브라우저 기본 컨트롤은 자체 언어 설정을 따를 수 있습니다.

## 처음 연결하기

개인용으로 직접 설정하는 절차입니다. Cloud 프로젝트를 관리하는 계정과 YouTube 채널을 소유한 계정은 다를 수 있습니다.

1. **채널 소유자 확인** — [YouTube 계정 전환](https://www.youtube.com/channel_switcher)에서 원하는 채널이 어느 Google 계정 아래에 있는지 확인합니다. 브랜드 채널이면 채널 이름과 핸들도 확인합니다.
2. **프로젝트 선택** — [Google Cloud 프로젝트 만들기](https://console.cloud.google.com/projectcreate)에서 전용 프로젝트를 만들거나 이 앱에 쓰는 기존 프로젝트를 선택합니다. 이후 각 화면 상단의 계정과 프로젝트가 맞는지 확인합니다. 다른 앱의 프로젝트나 자격증명을 재사용하지 마세요.
3. **API 사용 설정** — [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com)를 켭니다. 성과 분석을 사용한다면 [YouTube Analytics API](https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com)도 켭니다.
4. **테스트 사용자 등록** — [Google 인증 플랫폼](https://console.cloud.google.com/auth/overview)에서 시작하기를 누르고 앱 이름, 지원 이메일, 연락처를 입력합니다. 개인 테스트라면 외부를 선택하고 테스트 중 상태를 유지합니다. [대상](https://console.cloud.google.com/auth/audience) → 테스트 사용자 → 사용자 추가에서 **채널을 소유한 Google 계정의 이메일**을 저장하고 목록에 나타나는지 확인합니다.
5. **웹 클라이언트 생성** — 앱에서 **채널 연결 → 처음 연결하시나요? → 원본 복사**를 누릅니다. [클라이언트](https://console.cloud.google.com/auth/clients) → 클라이언트 만들기 → **웹 애플리케이션**에서 승인된 JavaScript 원본에 복사한 주소를 붙여넣습니다. 기본값은 `http://127.0.0.1:47831`입니다. 포트를 바꾸면 해당 원본도 등록해야 합니다. 리디렉션 URI는 비워 둡니다.
6. **연결 확인** — 웹 클라이언트 ID만 앱에 붙여넣습니다. 조회만 하려면 기본값을 유지합니다. 게시와 답글에는 업로드·관리 권한이 필요하며 Google이 제공하는 이 권한에는 삭제 권한도 포함됩니다. Google로 연결을 누르고 채널 소유 계정과 해당 브랜드 채널을 차례로 선택합니다. 직접 설정한 앱과 요청 권한을 확인한 뒤 승인합니다. 앱 상단에서 연결된 채널을 확인합니다.

JSON 파일이나 보안 비밀번호를 앱에 입력하지 마세요. 내려받은 인증 파일은 저장소 밖의 개인 폴더에 보관하세요.

## 연결 문제 해결

| 증상 | 확인할 사항 |
|---|---|
| `origin_mismatch` 또는 잘못된 클라이언트 | 웹 애플리케이션 유형인지 확인하고 원본을 다시 복사합니다. `localhost`와 `127.0.0.1`은 다른 원본입니다. |
| 접근 차단 또는 `access_denied` | 선택한 이메일이 같은 프로젝트의 테스트 사용자 목록에 있는지 확인합니다. 거부한 권한은 필요한 경우에만 다시 요청합니다. |
| 로그인 성공 후 채널 없음 | YouTube 계정 전환에서 채널 소유 이메일을 확인하고 그 계정으로 다시 연결합니다. 브랜드 채널 선택 단계에서 개인 계정을 고르지 않도록 주의합니다. |
| API 사용 중지 또는 팝업 차단 | 같은 프로젝트에서 필요한 API를 켜고 반영을 기다립니다. 팝업이 차단됐다면 로컬 앱 주소에만 허용합니다. |

## 공개 범위와 검증

[YouTube의 2026년 11월 2일 변경 기록](https://developers.google.com/youtube/data/revision_history)에 따르면 미검증 프로젝트의 API 업로드를 일괄 비공개로 제한하던 정책이 해제되었습니다. 이 앱은 **비공개를 기본값**으로 유지합니다. 공개로 설정하면 구독자 알림을 꺼도 누구나 볼 수 있습니다. 처리 후 **내 동영상 → 상태 다시 확인**에서 실제 공개 범위를 확인하세요.

[OAuth 검증 요건](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification)은 별도입니다. 개인 사용과 개발·테스트에는 예외가 적용될 수 있지만 사용자별 클라이언트 생성만으로 일반 배포의 검증이 면제되지는 않습니다. [YouTube 개발자 정책](https://developers.google.com/youtube/terms/developer-policies)을 준수하고, 할당량이나 검증 제한을 피하려고 프로젝트를 나누지 마세요.

## 영상과 초안 사용하기

1. MP4, MOV 또는 WebM 영상과 선택 사항인 JPG·PNG 썸네일 및 metadata.json을 엽니다. 아동용 여부, 합성 콘텐츠, 공개 범위와 알림을 설정하고 채널, 파일, 문구와 시각을 검토한 뒤 승인합니다. 썸네일, 영상 수정, 예약과 답글도 각각 승인합니다. 결과가 불분명하면 **내 동영상**에서 처리 상태와 공개 범위를 먼저 확인합니다. 단일 multipart 전송으로 자동 재시도와 이어 올리기는 지원하지 않습니다.
2. 영상 검색, 채널 분석과 댓글은 브라우저에서 확인합니다. 내 동영상에서 영상 수정과 답글 작성이 가능합니다. 예약 공개는 YouTube에서 처리합니다.

```json
{"schemaVersion":1,"title":"예시","description":"초안","tags":["예시"]}
```

선택 필드 `suggestedPublishAt`은 ISO 형식의 추천 시각입니다. 초안을 가져오면 비공개로 초기화되며 파일명만으로 로컬 파일을 읽을 수 없습니다. 로컬 서버는 정적 파일만 제공합니다. 브라우저에서 Google 로그인 모듈을 불러오고 Google API에 직접 요청합니다. 토큰은 메모리에만 보관하고 SDK 인증과 공유하지 않습니다. 연결 해제나 새로고침으로 세션을 종료하고 [Google 계정에서 권한을 철회](https://myaccount.google.com/connections)할 수 있습니다. 다운로드한 초안은 직접 관리하세요. MCP, 외부 게시 API, 백그라운드 작업은 제공하지 않습니다.

[YouTube 약관](https://www.youtube.com/t/terms) · [Google 개인정보처리방침](https://policies.google.com/privacy)
