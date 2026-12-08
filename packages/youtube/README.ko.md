# @yoonion/mimi-seed-youtube

[English](README.md)

```sh
npx @yoonion/mimi-seed-youtube
```

Node.js 22 이상과 최신 브라우저에서 실행하는 독립 로컬 앱입니다. 저장소 루트에서 `npm start --prefix packages/youtube`를 실행하세요. 전역 설치는 `npm install -g ./packages/youtube`로 하고 이후 `mimi-seed-youtube`로 엽니다. `--no-open`은 주소만 출력하고 `--port=47832`는 포트를 변경합니다. Ctrl+C로 종료합니다.

1. 별도 Google Cloud 프로젝트에서 YouTube Data API v3를 활성화합니다. 분석이 필요하면 YouTube Analytics API도 켭니다. OAuth 동의 화면을 설정하고 테스트 모드에서는 본인 계정을 테스트 사용자로 추가합니다.
2. OAuth 클라이언트 유형은 **웹 애플리케이션**, 승인된 JavaScript 원본은 `http://127.0.0.1:47831`로 지정합니다. 포트를 바꿨다면 원본도 맞춥니다. **채널 연결**에 클라이언트 ID만 입력합니다. 시크릿은 입력하지 마세요. 조회, 업로드·관리, 분석 중 필요한 권한을 고르고 연결한 채널을 확인합니다.
3. MP4, MOV 또는 WebM 영상과 선택 사항인 JPG·PNG 썸네일 및 metadata.json을 엽니다. 아동용 여부, 합성 콘텐츠, 공개 범위와 알림을 설정하고 채널, 파일, 문구와 시각을 검토한 뒤 승인합니다. 썸네일, 영상 수정, 예약과 답글도 각각 승인합니다. 결과가 불분명하면 **내 동영상**에서 처리 상태와 공개 범위를 먼저 확인합니다. 단일 multipart 전송으로 자동 재시도와 이어 올리기는 지원하지 않습니다. [감사를 받지 않은 프로젝트는 비공개 업로드로 제한될 수 있습니다.](https://developers.google.com/youtube/v3/docs/videos/insert)
4. 영상 검색, 채널 분석과 댓글은 브라우저에서 확인합니다. 내 동영상에서 영상 수정과 답글 작성이 가능합니다. 예약 공개는 YouTube에서 처리합니다.

```json
{"schemaVersion":1,"title":"예시","description":"초안","tags":["예시"]}
```

선택 필드 `suggestedPublishAt`은 ISO 형식의 추천 시각입니다. 초안을 가져오면 비공개로 초기화되며 파일명만으로 로컬 파일을 읽을 수 없습니다. 로컬 서버는 정적 파일만 제공합니다. 브라우저에서 Google 로그인 모듈을 불러오고 Google API에 직접 요청합니다. 토큰은 메모리에만 보관하고 SDK 인증과 공유하지 않습니다. 연결 해제나 새로고침으로 세션을 종료하고 [Google 계정에서 권한을 철회](https://myaccount.google.com/connections)할 수 있습니다. 다운로드한 초안은 직접 관리하세요. MCP, 외부 게시 API, 백그라운드 작업은 제공하지 않습니다.

[YouTube 약관](https://www.youtube.com/t/terms) · [Google 개인정보처리방침](https://policies.google.com/privacy)
