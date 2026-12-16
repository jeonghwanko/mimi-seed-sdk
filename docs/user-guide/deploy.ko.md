# 전체 배포

## 팀 콘솔 없이 기존 CI와 스토어 연결하기

앱 루트에서 실행한다. 로컬 모드에서는 이 PC가 기존 CI를 호출한다. Godot 내보내기·서명·내부 테스트 또는 TestFlight 업로드는 기존 Jenkins 잡에서 처리한다. 잡이 `VERSION_CODE`를 사용하고 테스트 대상으로 업로드하는지 먼저 확인한다. Jenkins 설정이 끝났다면 다시 등록할 필요가 없다.

1. `mimi-seed setup --only playstore,appstore`로 사용할 스토어 키를 연결한다. `mimi-seed notes --no-interactive`로 커밋 기반 초안을 얻는다.
2. `docs/releases.json`의 기존 `versions`에 버전을 추가한다. 스토어마다 문안과 이미지 중 필요한 항목만 넣는다. 이미지는 프로젝트 안의 PNG/JPEG 파일로 준비한다. iOS의 appId는 App Store Connect 숫자 ID다. 한 번에 플랫폼별 한 로캘을 처리한다.

```json
{
  "versions": {
    "1.2.0": {
      "android": "로딩 시간을 줄였습니다.",
      "ios": "로딩 시간을 줄였습니다.",
      "stores": {
        "android": {
          "packageName": "com.example.game", "locale": "ko-KR", "versionCode": 142,
          "images": [{ "type": "phoneScreenshots", "file": "art/play.png" }]
        },
        "ios": {
          "appId": "123456789", "locale": "ko", "versionCode": 143,
          "images": [{ "type": "APP_IPHONE_69", "file": "art/ios.png" }]
        }
      }
    }
  }
}
```

3. 아래 계획에서 잡, 브랜치, 빌드 번호를 확인한다. **빌드와 테스트 업로드를 승인할 때만** 해당 명령의 `--dry-run`을 `--yes`로 바꾼다. [Git 버전 증가](build-ci.ko.md)가 설정돼 있으면 지정한 빌드 번호를 커밋하고 push한다. Jenkins가 이미 업로드했다면 이 단계를 건너뛴다.

```bash
mimi-seed deploy --local --ci jenkins --platform android --release 1.2.0 --dry-run
mimi-seed deploy --local --ci jenkins --platform ios --release 1.2.0 --dry-run
```

4. Play 내부 테스트 트랙에서 해당 빌드를 확인한다. iOS는 처리 완료된 빌드를 편집 가능한 App Store 버전에 연결한다. 아래 명령은 CI를 실행하지 않고 스토어를 조회해 공지와 이미지의 반영 계획을 출력한다.

```bash
mimi-seed deploy --platform android --release 1.2.0 --skip-build
mimi-seed deploy --platform ios --release 1.2.0 --skip-build
```

5. 앱, 로캘, 문안, 파일을 확인한 뒤 **승인한 플랫폼만** 출력된 명령으로 반영한다. 대상이나 자료가 바뀌면 다시 검토한다. 기존 스크린샷은 삭제하지 않는다. **Play 이미지는 내부 테스트 외에도 공유되는 등록정보**다. iOS의 문안은 App Store의 새로운 기능이며 TestFlight 테스터 안내는 별도다. iOS는 일부만 반영될 수 있으므로 실패 시 스토어를 확인하고 성공한 파일을 제외한다. 정식 트랙 승격과 App Review 제출은 별도다.

## 선택 사항인 팀 콘솔 배포

기존 프로젝트 연결이나 원격 앱 ID가 있으면 아래 콘솔 흐름을 사용한다. `--local`은 기존 연결을 무시한다. 전체 옵션은 `mimi-seed deploy --help`에서 확인한다.

```text
CI 빌드 → 빌드 번호 확인 → 준비도 → 릴리스 노트 → 스토어 반영/승격
```

## 시작 전 조건

- `mimi-seed init`으로 앱 등록 완료
- 대상 플랫폼의 스토어 자격증명 연결
- CI를 사용할 경우 [빌드와 CI](build-ci.ko.md) 설정 완료
- `mimi-seed check`와 공급자별 위험 점검 완료
- Android versionCode 또는 iOS 빌드 번호 확인. 또는 `.mimi-seed.json`의 `release.versionCode`로 deploy가 git에서
  올리게 설정 ([빌드와 CI](build-ci.ko.md#빌드-번호를-deploy가-관리하게-하기))
- Console UI의 미게시 수정 정리

## 1. 항상 dry-run부터

빌드를 포함하는 Android 예시:

```bash
npx mimi-seed deploy \
  --platform android \
  --ci github \
  --workflow deploy.yml \
  --ref main \
  --version-code 142 \
  --dry-run
```

이미 빌드가 있다면:

```bash
npx mimi-seed deploy \
  --platform android \
  --skip-build \
  --version-code 142 \
  --dry-run
```

iOS는 `--platform ios`로 별도 실행한다.

## 2. 커밋 범위와 언어

릴리스 노트 범위를 명시하면 엉뚱한 커밋이 포함되는 것을 줄일 수 있다.

```bash
npx mimi-seed deploy \
  --platform android \
  --skip-build \
  --version-code 142 \
  --from v2.3.0 \
  --to HEAD \
  --language ko-KR \
  --dry-run
```

AI 릴리스 노트에는 `ANTHROPIC_API_KEY`가 필요하다. 먼저 `mimi-seed notes`로 노트만 생성·검토할 수도 있다.

## 3. 실제 실행

dry-run 결과, 대상 앱, versionCode/build, 트랙 또는 심사 대상, 릴리스 노트를 확인한 뒤 `--dry-run`을 제거한다.

```bash
npx mimi-seed deploy \
  --platform android \
  --skip-build \
  --version-code 142 \
  --from v2.3.0 \
  --to HEAD \
  --language ko-KR
```

대화형 터미널에서는 실제 production/심사 작업 전에 확인을 묻는다. `--yes`는 그 확인을 생략하므로 사람이
검토한 자동화에서만 사용한다. 비대화형 환경도 프롬프트를 기대하지 말고, 앞 단계에서 dry-run과 게이트를 강제한다.

## 4. CLI 전체 배포와 세부 MCP 도구의 차이

- CLI `deploy`: 정해진 전체 파이프라인을 한 번에 실행
- Play/App Store 스킬: 특정 트랙 승격, 스크린샷 교체, TestFlight 빌드 연결처럼 세부 제어
- `mimi-seed notes`: 릴리스 노트만 생성하거나 `--apply`로 적용
- `mimi-seed check`: Remote 준비도만 독립 실행

전체 파이프라인이 맞지 않으면 [스토어 운영](stores.ko.md)의 단계별 도구를 사용한다.

## 5. 완료 확인

- CI 공급자에서 빌드 성공과 산출물 확인
- Play Console에서 edit/track/release 상태 확인
- App Store Connect에서 버전, 빌드, 심사 상태 확인
- 적용된 locale별 릴리스 노트 확인
- 스토어 검토가 시작됐는지, staged rollout 비율이 의도와 같은지 확인
- 실제 앱 버전이 공개되기 전까지 모니터링

배포 성공 로그는 스토어 승인이나 전 사용자 공개 완료와 같은 뜻이 아니다.

## 실패 후 이어가기

- 빌드 실패: CI에서 수정·재실행. 성공한 빌드가 생기면 `--skip-build`
- versionCode 미상: CI 출력/스토어에서 확인 후 명시
- 준비도 블로커: 수정 후 `mimi-seed check` 재실행
- 스토어 API 거부: 공급자별 위험 점검과 [문제 해결](../troubleshooting.ko.md)
- 일부 단계만 성공: 현재 스토어 상태를 먼저 읽고 이미 적용된 단계를 반복하지 않기
