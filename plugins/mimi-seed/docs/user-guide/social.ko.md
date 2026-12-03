# 소셜 게시

Mimi Seed는 Facebook 페이지, Instagram 프로/크리에이터 계정, Threads 계정, TikTok Business Account에
출시 공지와 미디어를 게시할 수 있다. 플랫폼마다 계정과 토큰 요구사항이 다르다.

## 지원 범위

| 플랫폼 | 지원 | 제한 |
|---|---|---|
| Facebook | 페이지 사진 1장, 멀티포토 2~10장 | 개인 프로필 게시 아님 |
| Instagram | 이미지 1장, 캐러셀 2~10장 | 비즈니스/크리에이터 계정. 릴스·동영상·스토리 없음 |
| Threads | 텍스트, 이미지 1장, 영상 1개, 캐러셀 2~20장 | 텍스트 500자, Instagram과 별도 토큰 |
| TikTok Business | 검증된 URL의 공개 영상 | owned Business Account, 로컬 파일 직접 업로드 아님 |

모든 이미지·영상 게시에는 Meta 서버가 읽을 수 있는 **public HTTPS URL**이 필요하다. 로컬 경로, 사내망 URL,
로그인이 필요한 URL, 만료된 signed URL은 사용할 수 없다.

## 0. 소셜 서버 등록

게시 도구는 같은 패키지의 **별도 MCP 서버**가 제공한다. 앱 운영만 하는 에이전트가 소셜 도구를 싣지 않게 하기
위해서다. 메인 Mimi Seed 서버 옆에 한 번 등록한다 (같은 `~/.mimi-seed/` 자격증명을 읽는다):

```bash
claude mcp add mimi-seed-social -s user -- npx -y @yoonion/mimi-seed-mcp@latest mimi-seed-social-mcp
```

다른 클라이언트에서는 명령 `npx`, 인자 `-y @yoonion/mimi-seed-mcp@latest mimi-seed-social-mcp` 로 등록한다.
도구 이름은 등록 이름을 따른다 (Claude Code 에서는 예: `mcp__mimi-seed-social__social_publish`). 연결 확인은
`social_status` 로 한다. YouTube 로그인과 영상 제작은 메인 서버에 그대로 있다. 소셜 서버는 `social_publish` 의
`youtube` 대상에만 그 로그인을 쓴다.

**설정은 따로다.** `env` 는 등록마다 따로라 소셜 서버는 메인 서버의 설정을 물려받지 않는다. `MIMI_SEED_APPROVAL`
(과 `MIMI_SEED_APPROVAL_TELEGRAM_*` 변수)을 소셜 서버에도 넣는다 — 안 넣으면 기본값 `auto` 로 돌아, 봇의 공개 게시가
에이전트의 `confirm` 만으로 나간다. 지금 모드는 `social_status` 가 보여 준다. `telegram` 이면 소셜 서버도 메인 서버와
**같은 승인 봇**을 쓰면 된다 — 한 컴퓨터의 Mimi Seed 서버는 모두 봇 하나를 함께 쓸 수 있다.

## 1. 계정 연결

처음이라면 한 장짜리 [소셜 초기 설정 체크리스트](social-setup-checklist.ko.md)를 따라 한다. 플랫폼 콘솔에서 준비할 것,
한 번에 연결하는 명령, 확인 방법이 정리돼 있다.

```bash
npx mimi-seed auth meta
npx mimi-seed auth status --all
```

YouTube와 TikTok까지 한 번에 연결하려면 대신 `npx mimi-seed auth social`을 실행한다. 이미 연결된 것은
건너뛰고, 만료가 임박한 토큰은 다시 연결한다.

필요한 플랫폼만 연결할 수도 있다.

```bash
npx mimi-seed auth facebook
npx mimi-seed auth instagram
npx mimi-seed auth threads
npx mimi-seed auth tiktok
```

여러 계정은 이름 있는 프로필로 저장하고 프로젝트별로 매핑한다.

```bash
npx mimi-seed auth facebook --profile my-app
npx mimi-seed auth instagram --profile my-app
npx mimi-seed auth threads --profile my-app
```

```json
{ "socialProfiles": { "facebook": "my-app", "instagram": "my-app", "threads": "my-app" } }
```

위 JSON을 프로젝트의 `.mimi-seed.json`에 넣는다. 매핑은 자동 적용되며 MCP 도구의 명시적 `profile`
인자가 있으면 그것이 우선한다. 매핑이 없으면 기존 기본 계정 파일을 계속 사용한다.

토큰 발급과 계정 유형은 [계정 연결 레퍼런스](../credentials.ko.md#facebook)를 참고한다.
TikTok은 별도의 앱 심사와 콜백이 필요하므로 [TikTok Business 설정 가이드](../tiktok-business-setup.ko.md)를
먼저 완료한다.

## 2. 게시 전 계정 확인

Claude/Codex에 요청한다.

```text
연결된 Facebook 페이지, Instagram 계정, Threads 계정을 조회해서 사용자명과 ID만 보여줘.
게시하지 마.
```

에이전트는 `facebook_get_page`, `instagram_get_account`, `threads_get_account`를 사용해 실제 API 연결을 검증한다.

## 3. 첫 게시

Threads 텍스트:

```text
Threads에 다음 문구를 게시하기 전에 최종 미리보기를 보여줘:
"새 버전이 출시됐습니다. 더 빠른 시작 화면과 알림 설정 개선을 확인해보세요."
내가 확인하기 전에는 게시하지 마.
```

Threads 영상:

```text
https://cdn.example.com/releases/2.4.0/demo.mp4 영상을 Threads에 올릴 게시물로 준비해줘.
계정, 본문, 영상 URL, 대체 텍스트를 확인하고 최종 미리보기를 보여줘. 내가 확인한 뒤에만 게시해.
```

Instagram 이미지:

```text
Instagram에 https://cdn.example.com/releases/2.4.0/launch.jpg 이미지를 올릴 예정이야.
캡션을 다듬고 이미지 URL 접근 여부와 계정을 확인한 뒤 미리보기만 보여줘.
```

Facebook 멀티포토:

```text
이 public URL 3개로 Facebook 멀티포토 출시 공지를 준비해줘.
순서와 본문을 먼저 보여주고 확인 후에만 게시해.
```

## 4. 게시 확인

도구 결과의 media ID와 permalink를 보관한다. permalink 조회가 best-effort라 비어 있을 수 있으므로, 필요하면
플랫폼 앱/페이지에서 최신 게시물을 직접 확인한다. 이미지·영상·캐러셀은 Meta 처리 때문에 몇 초 이상 걸릴 수 있다.

## 5. 여러 플랫폼에 한 번에 게시

같은 공지를 여러 플랫폼에 올리려면 한 번에 요청한다.

```text
"버전 2.4 출시" 를 https://cdn.example.com/releases/2.4.0/hero.png 와 함께 Facebook, Instagram, Threads 에 올려줘.
먼저 계획을 보여줘.
```

에이전트는 `social_publish`를 쓴다. 먼저 플랫폼별 계획과 게시를 막는 문제(500자를 넘는 Threads 게시물, 이미지
없는 Instagram, 연결되지 않은 플랫폼 등)를 보여준다. 모든 플랫폼이 통과하고 사용자가 승인하기 전에는 어디에도
게시하지 않는다. 승인 후에는 플랫폼별 결과를 받는다. 실패한 곳이 있으면 같은 게시물로 다시 요청할 때 그
플랫폼만 다시 보내고, 이미 올라간 곳은 건너뛴다. 같은 게시물(플랫폼·계정·내용이 같음)은 다시 올려 달라고(repost, 아래) 하지 않는 한 두 번 올라가지 않는다.

결과를 알 수 없는 플랫폼(타임아웃 등)은 자동으로 다시 보내지 않고, 확인할 때까지 그 계정에는 내용을 바꾼
게시물도 올라가지 않는다. 플랫폼에서 직접 확인한 뒤 에이전트에게 알려준다.

| 확인 결과 | 에이전트에게 | 같은 게시물로 다시 요청하면 |
|---|---|---|
| 올라가 있음 | "올라가 있어" | 게시됨으로 기록하고(`markPosted`) 아무것도 보내지 않는다 |
| 없음 | "없어, 다시 보내줘" | 다시 보낸다(`resendUnknown`) |

위 결과는 **같은** 게시물로 다시 요청할 때의 이야기다. 어느 쪽이든 계정의 막힘이 풀리므로, 그사이 글·이미지·영상을
고쳤다면 고친 게시물은 다른 게시물로 보고 올라간다. 고친 내용으로 요청하면서 "올라가 있어"라고 하면 플랫폼에 둘
다 남는다. 고친 내용으로 "다시 보내줘"라고 하면 고친 것만 올라가고, 이전 것은 확인되지 않은 채로 남는다. 이전
것만 기록하고 아무것도 보내지 않으려면 원래 내용 그대로 요청한다. TikTok은 예외로, 다시 보낼 때는 항상 같은
영상의 새 계획을 쓴다(아래 참고).

같은 내용을 일부러 다시 올리려면 그렇게 말한다("한 번 더 올려줘"). 에이전트가 `repost`를 넘긴다. 그렇지 않으면
같은 요청은 건너뛴다.

YouTube는 로컬 영상 파일과 채널 ID가 필요하고, 따로 요청하지 않으면 비공개로 올라간다. TikTok은
`tiktok_business_plan_video_post`로 계획을 먼저 만들어야 한다. TikTok은 같은 계획을 두 번 게시하지 않으므로,
다시 올리거나 결과를 모를 때 다시 보내려면 새 계획이 필요하다.

## 토큰 만료

- Facebook/Instagram: 오류에 표시된 `mimi-seed auth <platform>`으로 새 토큰 연결
- Threads: 만료 전 `mimi-seed auth threads` 또는 `threads_refresh_token`으로 갱신
- 이미 만료·철회된 Threads 토큰: 새 토큰으로 재연결
- `mimi-seed setup`은 저장된 만료일 7일 전부터 재연결 대상으로 표시

Meta OAuth code 190이나 401은 원문만 보여주지 않고 정확한 복구 명령으로 변환된다.

## 운영 체크리스트

- 대상 계정과 페이지 이름 확인
- 텍스트, 멘션, 해시태그, 링크 최종 검토
- 이미지·영상 URL을 로그아웃 상태에서 열 수 있는지 확인
- 캐러셀 순서와 플랫폼별 장수 제한 확인
- 공개 시점과 앱 스토어 실제 배포 시점 일치
- 플랫폼별 도구로 올릴 때는 중복 게시를 막기 위해 게시 결과 ID 기록 (`social_publish`는 이 기록을 대신 남긴다)
- API 게시 후 플랫폼에서 렌더링과 링크 확인

## 실패 복구

- URL fetch 실패: public HTTPS와 응답 Content-Type 확인, signed URL 만료 연장
- 계정 유형 오류: Instagram 프로/크리에이터 전환과 권한 확인
- 권한 부족: Meta 앱의 필요한 권한과 대상 페이지/계정 role 확인
- 미디어 처리 timeout: 같은 요청을 즉시 반복해 중복 게시하지 말고 플랫폼에서 결과를 먼저 확인
- 500자/장수 제한: 문구나 이미지 수를 줄인 뒤 새 미리보기 생성
