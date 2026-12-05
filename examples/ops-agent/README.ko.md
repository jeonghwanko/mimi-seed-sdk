# 운영 에이전트 예제

[English](README.md)

정해진 시간에 혼자 앱 운영을 처리하고, 컴퓨터 밖으로 나가는 일은 먼저 Telegram으로 묻는 에이전트입니다. 패키지가
아니라 복사해서 쓰는 출발점입니다. Mimi Seed는 도구 층으로 남고, 복사한 폴더에 내 앱, 말투, 상태가 들어갑니다.

한 번 실행하면 **루틴** 하나가 돕니다. 루틴은 프롬프트와 그 루틴이 부를 수 있는 도구 목록입니다. Windows 작업
스케줄러가 `run.ps1`을 실행하고, `run.ps1`은 그 도구만 쥔 `claude -p`를 띄운 뒤 결과를 Telegram으로 보냅니다.

| 루틴 | 시각 | 컴퓨터 밖으로 나가는 것 |
|---|---|---|
| `morning-brief` | 매일 08:30 | 없음. 스토어, 안정성 지표, 리뷰, 수익, 경쟁 앱을 읽고 보고만 합니다 |
| `review-replies` | 매일 09:00 | 스토어 리뷰 답변. 한 건씩 Telegram에서 승인합니다 |

## 안전 장치

- **Telegram 승인.** 두 루틴 모두 Mimi Seed 서버를 `MIMI_SEED_APPROVAL=telegram`으로 띄웁니다. 파괴적 호출과 확인
  플래그를 보낸 호출은 Approve 버튼을 누를 때까지 기다립니다
  ([팀 보안](../../docs/user-guide/team-security.ko.md#텔레그램-승인)). 서버가 다른 승인 모드를 보고하면 `review-replies`는
  멈춥니다.
- **루틴의 도구만.** `run.ps1`은 루틴의 `tools:` 목록을 `MIMI_SEED_TOOLS`로 넘겨 다른 도구는 등록조차 되지 않게
  합니다. Claude는 `--permission-mode dontAsk`로 돌아서 그 MCP 도구 호출, 작업 폴더 읽기, 루틴의 `writes:` 줄이
  정한 곳의 쓰기만 할 수 있고, 나머지 호출은 묻지 않고 거절됩니다. `morning-brief`는 남이 쓴 글을 읽기
  때문에 파일을 하나도 쓸 수 없고(`writes: none`), `review-replies`가 읽을 것을 남길 수 없습니다. 실행 기록은
  모델이 아니라 `run.ps1`이 씁니다. 셸과 웹 도구는 빼고, `--setting-sources project`로 내 사용자
  설정(허용 규칙, 훅)이 실행에 섞이지 않게 합니다. 셸이 있으면 `~/.mimi-seed/` 자격 증명을 직접
  읽을 수 있고, 리뷰에 숨은 프롬프트가 그걸 시킬 수 있기 때문입니다.
- **서버 버전 고정.** MCP 서버 버전은 `config.json`의 `mimiSeedVersion`(정확한 버전)에서 가져옵니다. 새 릴리스는
  내가 이 줄을 바꿀 때만 무인 에이전트에 들어가고, npm이 밤사이 내준다고 바뀌지 않습니다.
- **실행이 기다리는 동안 승인합니다.** 승인은 실행이 기다리는 동안(`-ApprovalWaitSeconds`, 기본 300초)에만
  유효합니다. 승인은 실행과 함께 끝나는 서버 프로세스에 남기 때문입니다. 그 뒤에 누르면 아무 일도 일어나지 않고,
  다음 실행이 다시 묻습니다. 답변은 보내기 전에 `state/replies/pending.jsonl`에 적어 두므로, 다음 실행은 새 문구를 쓰지
  않고 **같은 문구**로 묻습니다. 한 실행에서 답이 없는 요청이 하나 생기면 그 뒤로는 보내지 않고, 대기 답변은
  `maxRepliesPerRun`개를 넘지 않습니다. 거절하지 않고 그냥 둔 요청은 답하거나 7일 뒤 만료될 때까지 앞자리를
  차지합니다. 실행이 끝난 뒤에도 옛 승인 메시지의 버튼은 남지만, 그때 눌러도 아무 일도 일어나지 않습니다.
- **두 번 올리거나 다른 답변을 덮어쓰지 않습니다.** 저장된 답변을 보내기 전에 그 리뷰에 아직 개발자 답변이
  없는지 확인하고(스토어 답변은 기존 답변을 교체합니다), 스토어가 답변 여부를 확인해 주지 못한 리뷰는 건너뜁니다.
  `run.ps1`은 한 번에 한 실행만 `state/`를 쓰게 합니다.
- **코드가 막는 것과 지시가 막는 것.** 승인, 도구 목록, 파일 제한, 한 번에 한 실행은 서버, Claude Code,
  `run.ps1`이 강제합니다. 루틴의 규칙(답 없는 요청 뒤에 멈추기, 기존 답변 확인)은 모델에 대한 지시입니다. 지시를
  놓쳐도 최악의 경우는 휴대폰에 승인 요청이 하나 더 오는 것이고, 승인 없는 게시는 일어나지 않습니다.
- **일부러 뺀 도구.** `playstore_update_listing`과 `playstore_update_details`는 공개 중인 Play 스토어 화면의 변경을 커밋하고,
  `appstore_update_localization`은 App Store 문구를 바꿉니다(프로모션 텍스트는 출시된 버전에서도 바로 바뀝니다).
  이제 이 도구들도 `confirm`을 받고 답변처럼 승인을 묻지만, 그 변경 전의 `mimiSeedVersion`에서는 승인 없이
  실행됩니다. 어떤 루틴도 이 도구를 쓰지 않습니다. 스토어 문구는 무인 실행에서 바뀌면 안 되기 때문입니다.

## 설정

필요한 것: Windows, Node 22 이상, 로그인한 [Claude Code](https://docs.claude.com/en/docs/claude-code), 스토어
자격 증명(`mimi-seed setup`).

1. 이 폴더를 공개 리포 밖의 비공개 위치(예: `~/ops-agent`)로 복사합니다. 복사본에는 실제 앱 ID가 들어갑니다.
2. `config.example.json` → `config.json`, `voice.example.md` → `voice.md`로 바꾸고 내용을 채웁니다.
   `mimiSeedVersion`에는 쓰고 있는 Mimi Seed 버전(`npm view @yoonion/mimi-seed-mcp version`)을 적습니다.
3. @BotFather로 Telegram 봇을 **두 개** 만듭니다.
   - **승인 봇**: Mimi Seed만 씁니다.
   - **알림 봇**: `run.ps1`이 보고를 보낼 때 씁니다.

   Mimi Seed가 승인 봇의 업데이트를 읽으므로, 승인 봇은 다른 곳에서 쓰면 안 됩니다. **두 봇에 각각 메시지를
   하나씩 보내세요**(예: `/start`). 봇은 먼저 말을 걸 수 없어서, 보내지 않으면 승인 요청이 실패합니다.
4. 사용자 환경 변수를 설정합니다. 비밀 값은 어떤 파일에도 넣지 않습니다.

   | 변수 | 값 |
   |---|---|
   | `MIMI_SEED_APPROVAL_TELEGRAM_TOKEN` | 승인 봇 토큰 |
   | `MIMI_SEED_APPROVAL_TELEGRAM_CHAT_ID` | 내 Telegram 숫자 사용자 ID |
   | `OPS_AGENT_TELEGRAM_TOKEN` | 알림 봇 토큰 |
   | `OPS_AGENT_TELEGRAM_CHAT_ID` | 내 Telegram 숫자 사용자 ID |

5. 예약 실행용 Claude 로그인을 따로 만듭니다. `claude setup-token`을 실행하고, 출력된 안내대로 토큰을 사용자 환경
   변수로 설정합니다. 대화형 로그인은 실행 사이에 만료될 수 있고, Claude Code는 이를 stderr
   (`state/stderr-<routine>.txt`)에 경고합니다.
6. 루틴을 직접 한 번 돌려 보고 출력을 읽습니다.

   ```powershell
   .\run.ps1 -Routine morning-brief -NoNotify
   ```

7. 예약을 등록합니다. 시각은 각 루틴의 `schedule:` 줄에서 읽습니다.

   ```powershell
   .\register-tasks.ps1
   ```

`market_watch_app`은 직접 저장한 기준선과 경쟁 앱을 비교합니다. 첫 실행 전에 대화형 세션에서 경쟁 앱마다
`market_save_baseline`을 한 번 부르고, 변화를 읽은 뒤에도 다시 부르세요.

작업은 Windows에 로그인해 있고 컴퓨터가 깨어 있을 때만 돕니다(배터리에서도 돕니다). 컴퓨터가 잠든 사이에 정한
시각이 지난 작업은 깨어날 때 돕니다. Claude 데스크톱 앱의 예약 작업으로도 같은
프롬프트를 돌릴 수 있지만, 앱이 열려 있을 때만 돕니다.

## 파일

```
run.ps1               루틴 하나 실행: MCP 설정 생성, claude -p 실행, 보고 전송
register-tasks.ps1    루틴마다 Windows 예약 작업 하나 등록
routines/*.md         루틴: 시각, 허용 도구, 쓰기 범위, 프롬프트
config.json           내 앱 목록 (config.example.json에서)
voice.md              답변 말투 (voice.example.md에서)
state/                첫 실행 때 생성: replies/ (pending.jsonl, done.jsonl), runs/, last-<routine>.txt,
                      stderr-<routine>.txt, run.lock, mcp-<routine>.json (생성된 MCP 설정, 비밀 값 없음)
```

## 문제가 생기면

- **보고에 승인 모드가 `telegram`이 아니라고 나오거나 문제가 적혀 있다.** MCP 설정은 승인 봇 값을
  `${MIMI_SEED_APPROVAL_TELEGRAM_TOKEN}`, `${MIMI_SEED_APPROVAL_TELEGRAM_CHAT_ID}`로 넘기고, Claude Code가 환경
  변수에서 채웁니다. 두 값이 **사용자** 변수로 설정됐는지 확인하고, 예약 작업이 볼 수 있게 로그아웃했다가 다시
  로그인하세요. 설정이 잘못되면 Mimi Seed는 확인이 필요한 작업을 모두 거절합니다. 묻지 않고 올리는 일은 없습니다.
- **보고에 요청이 승인을 받지 못했다고 나온다**(내가 거절했다는 뜻이 아님). 승인 채널이 실패한 것입니다. 예를
  들어 승인 봇에 메시지를 보낸 적이 없을 때 그렇습니다. 답변은 대기 상태로 남으니, 채널을 고치면 다음 실행이 다시
  묻습니다.
- **보고에 "skipped: another ops-agent run is still active"가 나온다.** 두 실행이 겹친 것입니다. 예를 들어
  컴퓨터가 깨어날 때 두 루틴이 함께 시작한 경우입니다. 건너뛴 루틴은 다음 시각에 돌거나, 직접 실행하세요.
- **Telegram에 아무것도 안 온다.** `state/last-<routine>.txt`와 `state/runs/`를 보고, `-NoNotify`로 직접 실행해
  보세요.
- **같은 답변 승인을 계속 묻는다.** 실행이 기다리기를 멈춘 뒤에 눌렀기 때문입니다. 다음 실행이 같은 문구로 다시
  묻습니다. 그때 승인하거나, 더는 올리고 싶지 않으면 거절하세요. 답이 없는 답변은 7일 뒤 버립니다.

## 루틴 추가

`routines/<name>.md`에 `schedule:` 줄(HH:MM, 매일), `tools:` 줄(쉼표로 구분한 Mimi Seed 도구 이름), `writes:`
줄(쓸 수 있는 `state/` 아래 폴더, 또는 `none`)을 쓰고 그 아래에 프롬프트를 씁니다. 남이 쓴 글을 읽기만 하고
보내는 것이 없는 루틴에는 `writes: none`을 주세요. 소셜 도구(`social_publish`, `facebook_*`, `instagram_*`, `threads_*`, `tiktok_*`)는
소셜 서버가 제공하고, `run.ps1`은 루틴에 소셜 도구가 있을 때만 그 서버를 등록합니다. 그다음
`register-tasks.ps1`을 다시 실행합니다.

도구를 넣기 전에 [`tool-manifest.json`](../../packages/mcp-server/tool-manifest.json)에서 분류를 확인하세요. 확인
파라미터가 없는 `write` 도구는 묻지 않고 실행됩니다.
