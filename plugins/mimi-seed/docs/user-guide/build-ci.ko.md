# 빌드와 CI

Godot 표준판 프로젝트라면 [Godot 모바일 빌드와 테스트 업로드](godot-mobile.ko.md)에서 시작한다.
선택적으로 생성하는 템플릿은 GitHub Actions에서 실행된다. 아래에서는 기존 GitHub Actions, GitLab CI,
Jenkins 작업을 연결하는 방법을 다룬다. 서명, 컴파일, 테스트와 결과물 보관은 CI에서 처리한다.

## 지원 경로

| CI | Mimi Seed가 하는 일 | 버전 번호 처리 |
|---|---|---|
| GitHub Actions | workflow_dispatch 트리거, run 추적 | run ID를 versionCode로 쓰지 않음. 명시적으로 전달하거나 deploy가 git에서 올림 |
| GitLab CI | pipeline 트리거, 상태 추적 | pipeline ID를 versionCode로 쓰지 않음. 정한 번호를 `VERSION_CODE`로 전달 |
| Jenkins | 파라미터 빌드 트리거, queue/build 추적 | build number는 실행 식별자이며 versionCode와 분리됨. 정한 번호를 `VERSION_CODE`로 전달 |

## 1. CI 자체가 먼저 할 수 있어야 하는 것

Mimi Seed를 붙이기 전에 공급자 화면에서 수동 실행이 성공해야 한다.

- Android: release variant 빌드, 키스토어 서명, AAB 생성, 필요하면 Play 업로드
- iOS: archive/export, 인증서·프로비저닝, IPA 또는 App Store Connect 업로드
- 실패 시 non-zero 종료
- 최종 versionCode/build number를 사람이 확인할 수 있게 출력
- 비밀값은 CI secret store에서 주입

Mimi Seed는 고장 난 빌드 스크립트를 대신 고치거나 로컬에서 우회 컴파일하지 않는다.

## 2. 연결

GitHub Actions:

```bash
npx mimi-seed deploy setup-github
```

GitLab:

```bash
npx mimi-seed deploy setup-gitlab
```

Jenkins:

```bash
npx mimi-seed deploy setup-jenkins
```

GitHub PAT에는 대상 저장소와 workflow를 실행·조회할 권한이 필요하다. GitLab PAT에는 `api` 범위가 필요하다.
Jenkins는 URL, 사용자, API token, Android/iOS job 이름을 저장 전에 실제로 검증한다.

## 3. 빌드를 포함한 dry-run

GitHub Actions 예시:

```bash
npx mimi-seed deploy \
  --platform android \
  --ci github \
  --workflow deploy.yml \
  --ref main \
  --version-code 142 \
  --dry-run
```

GitLab은 `--ci gitlab --ref main`, Jenkins는 `--ci jenkins`를 사용한다. 실제로 허용되는 옵션은
`mimi-seed deploy --help`가 기준이다.

> GitHub run ID, GitLab pipeline ID, Jenkins build number는 모두 실행 ID입니다. `versionCode`는 CI 산출물에서
> 확인해 `--version-code <N>`으로 매번 명시하거나, 아래처럼 deploy가 번호를 관리하게 하세요.

## 빌드 번호를 deploy가 관리하게 하기

`--version-code`를 매번 넘기는 대신, 스토어 빌드 번호를 git의 JSON 파일에 두고 `mimi-seed deploy`가 올리게 할 수
있다. `.mimi-seed.json`에 그 파일을 선언한다.

```json
{
  "release": {
    "versionCode": { "file": "build-version.json", "android": "androidVersionCode", "ios": "iosBuildNumber" }
  }
}
```

- `file`은 `.mimi-seed.json`이 있는 폴더 기준 상대 JSON 경로다. 절대 경로나 저장소 밖 경로는 거절한다.
- `android` / `ios`는 그 파일의 최상위 키 이름이며 값은 양의 정수다. 빠진 플랫폼은 계속 `--version-code`를 쓴다.

설정된 플랫폼을 빌드할 때 deploy는 저장소가 `--ref` 브랜치에 있고 스테이징된 변경이 없으며 버전 파일이
수정되지 않았는지 확인한다. 이어 `origin`을 fetch하고, 로컬이 뒤처졌으면 fast-forward하며, 기록이 갈라졌거나
push하지 않은 커밋이 있으면 멈춘다. 그다음 새 번호(현재 값 + 1, 또는 `--version-code <N>`. 현재 값보다 커야 함)를
쓰고 그 파일만 `release(<platform>): <key> <N>`으로 커밋해 `origin <ref>`에 push한다. push가 실패하면 로컬 커밋을
되돌린다. 이 단계는 `--yes`와 CI 검증 뒤, 배포 기록을 만들기 전에 실행된다. `--dry-run`은 git을 건드리지 않고
올릴 번호만 보여준다. `--skip-build`와 `--resume`은 번호를 올리지 않는다.

CI는 그 번호를 `VERSION_CODE` 파라미터(Jenkins) 또는 파이프라인 변수(GitLab)로 받는다. CI 잡은 그 번호로 빌드하고
자기 버전 커밋을 따로 만들지 않아야 한다. GitHub Actions는 workflow가 선언하지 않은 `workflow_dispatch` 입력을
거절하므로 번호를 보내지 않는다. workflow는 커밋된 파일에서 번호를 읽는다.

## 4. 이미 빌드가 끝났다면

CI를 다시 시작하지 않는다.

```bash
npx mimi-seed deploy \
  --platform android \
  --skip-build \
  --version-code 142 \
  --dry-run
```

이 경로는 이미 스토어에 업로드된 빌드나 별도 CI에서 만든 빌드를 출시 파이프라인에 연결할 때 사용한다.

## Claude/Codex 요청 예시

```text
등록된 CI 설정과 최근 빌드를 조회해줘. 쓰기 작업은 하지 말고 실패 원인과 다음 명령만 알려줘.
```

```text
GitHub Actions의 deploy.yml을 main에서 실행하고 완료까지 추적해줘. 실제 스토어 출시는 하지 마.
```

MCP에서는 `ci_*` 도구로 GitHub/GitLab 빌드를 다룬다. Jenkins는 에이전트에게 잡 실행을 요청하면
`jenkins_trigger_build`(먼저 미리보기, 승인 후에만 실행) → `jenkins_get_queue_item`에서 정확한 빌드 번호 →
`jenkins_get_build_status` 순서로 진행한다. CLI `deploy`도 Jenkins 빌드를 실행·추적한다.

MCP 트리거는 요청마다 `request_id`를 가진다. 같은 `request_id`로 재호출하면 잡을 다시 실행하지 않고 기록된
결과를 돌려준다. `pending`은 그 요청이 아직 전송 중이라는 뜻이니 잠시 뒤 같은 ID로 다시 확인한다.
결과가 `unknown`이면 Jenkins에서 확인하고, 새 ID로 다시 실행하지 않는다. 기록은 같은
Jenkins URL·사용자 기준으로 이 PC의 `~/.mimi-seed/jenkins-build-requests/`에 남으며 다른 PC까지 보장하지 않는다.
재시도를 위해 기록을 삭제하지 않는다.

## 실패 복구

- workflow를 못 찾음: 파일명이 `.github/workflows/`의 실제 파일과 같은지 확인
- 401/403: PAT 범위, 저장소 소유자/namespace, Enterprise host 확인
- 빌드는 성공했지만 versionCode 미상: CI 출력에서 번호를 확인한 뒤 `--skip-build --version-code <N>`
- Jenkins queue에서 멈춤: Jenkins executor와 job 권한 확인
- 30분 타임아웃: 공급자에서 빌드 상태를 확인한 뒤 완료됐다면 `--skip-build`로 이어가기

다음 단계는 [출시 준비도](release-readiness.ko.md)와 [전체 배포](deploy.ko.md)다.
