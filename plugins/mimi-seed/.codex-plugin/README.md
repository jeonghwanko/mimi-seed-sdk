# mimi-seed Codex Plugin

이 플러그인은 `@yoonion/mimi-seed-mcp` MCP 서버와 Codex 스킬을 함께 번들링합니다. Codex에서 Mimi Seed 도구를 설치하면 Firebase, AdMob, Google Play, App Store Connect 운영 작업을 대화형으로 실행할 수 있습니다.

## 설치

```bash
codex plugin marketplace add jeonghwanko/mimi-seed-sdk
codex plugin add mimi-seed@yoonion
```

소스 체크아웃에서는 `npm run setup:codex` 한 명령으로 같은 과정을 실행할 수 있습니다. 설치 후에는
새 대화를 시작해야 스킬과 MCP 도구가 로드됩니다.

처음 설치한 뒤 앱 빌드·스토어 배포·Firebase/AdMob·소셜 게시까지 이어지는 사람용 절차는
[`docs/user-guide/README.ko.md`](../docs/user-guide/README.ko.md)에서 시작합니다.

## 포함 내용

- **MCP 서버**: `mimi-seed` (`@yoonion/mimi-seed-mcp`)
- **스킬** (`skills/`):
  - `mimi-seed` — 범용 진입 (상태 점검 → 준비도 → 릴리스 노트 → 스토어 적용)
  - `mimi-seed-onboarding` — 처음 사용 (설치 확인 → 뭘 할 수 있는지 → 최소 자격증명 → 첫 안전한 액션)
  - `playstore-publish` — Google Play 등록정보·이미지·릴리스 노트·트랙 출시/승격
  - `onestore-console` — 로그인된 ONEconsole에서 APK 업로드·상품정보 수정·사전예약·검증 요청
  - `appstore-publish` — App Store Connect What's New + 스크린샷 업로드
  - `deploy` — CI 빌드 → 블로커 점검 → 릴리스 노트 → 스토어 적용 풀 파이프라인
  - `video-create-publish` — story/쇼츠 제작 → 타이포·크롭 검수 → 렌더 검증 → 선택적 YouTube 게시
  - `game-intro-short` — 실제 플레이 촬영, 결과 검증, 게임 쇼츠 편집과 현지화
  - `pdf-design-quality` — 한글 서체, 읽는 순서, 모바일 PDF 렌더 검수
  - `mimi-seed-install` — git 체크아웃을 소스에서 설치·등록 (기여자 / 미배포 코드)
  - `mimi-seed-update` — 서버·스킬·CLI를 최신으로 올리고 실제 돌고 있는 버전까지 검증
- **에이전트 가이드**: `docs/agent-guide.md` — deferred-tool 로딩(`ToolSearch select:`) 패턴과 도메인별 배치,
  호출 순서, 비가역 작업 안전수칙

## 사전 조건

App Store Connect 작업을 쓰기 모드로 실행하려면 먼저 로컬 인증을 완료합니다.

```bash
npx -y @yoonion/mimi-seed-mcp mimi-seed-appstore-auth
```

원격 Mimi Seed 계정 토큰으로 HTTP MCP를 연결하려면 CLI에서 다음 명령을 사용할 수 있습니다.

```bash
mimi-seed init
mimi-seed mcp codex --write
```

원격 PAT는 `config.toml`에 평문으로 저장되지 않습니다. Codex를 실행하는 환경의 `MIMI_SEED_TOKEN`에 PAT를
설정하고 Codex를 다시 시작하세요. 원격 항목 이름은 로컬 stdio 서버와 충돌하지 않는 `mimi-seed-remote`입니다.

## 프로젝트 측 설정

프로젝트에서 `mimi-seed init`을 실행하면 Claude Code용 `.claude/mimi-seed.md`와 Codex용 `AGENTS.md`에 같은 운영 컨텍스트가 기록됩니다.

## 보안

자격증명은 내 컴퓨터의 `~/.mimi-seed/` 에만 저장되며(권한 `0600`), 이 플러그인 번들에는 비밀값이 들어 있지
않습니다. 파괴적 도구는 `confirm=true` 로 다시 호출하기 전까지 미리보기만 보여주고 아무것도 바꾸지 않습니다. 팀에서 자격증명을 나누는 방법은
[`docs/user-guide/team-security.ko.md`](../docs/user-guide/team-security.ko.md), 취약점 제보는 공개 이슈가 아니라
[`SECURITY.md`](../SECURITY.md) 의 비공개 경로로 해주세요.
