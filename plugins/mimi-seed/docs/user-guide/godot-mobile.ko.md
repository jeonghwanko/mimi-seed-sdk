# Godot 모바일 빌드와 테스트 업로드

[English](godot-mobile.md) · [빌드와 CI](build-ci.ko.md)

GitHub 호스팅 러너에서 Android 앱 번들(AAB)은 Linux로, iOS 패키지(IPA)는 macOS로 빌드하고 서명한다. 기본 워크플로는 수동으로 요청할 때만 실행된다. 업로드는 기본적으로 꺼져 있다. 업로드를 선택하면 Google Play 내부 테스트 또는 TestFlight 처리를 위한 App Store Connect로 전송한다. 정식 출시, 앱 심사 제출, TestFlight 그룹 배정은 별도로 진행한다.

## 1. 워크플로 최초 생성

Node.js 22 이상, Actions를 활성화한 GitHub 저장소, 저장소 루트에 `project.godot`이 있는 Godot 4.5 이상 표준판 프로젝트가 필요하다. C# 프로젝트는 지원하지 않는다. 러너 사용 시간과 결과물 보관에는 비용이 발생할 수 있다. CLI로 실행하려면 GitHub CLI를 설치하고 `gh auth login`으로 로그인한 뒤 `gh repo view`로 대상 저장소를 확인한다. 저장소의 Secret 이름 조회와 워크플로 실행 권한이 필요하다.

터미널, Codex 또는 Claude Code에서 저장소 루트를 열고 예제의 버전을 사용 중인 안정판 버전으로 바꿔 실행한다.

```sh
npx mimi-seed@latest init --local --godot-actions 4.6.2
```

기존 로컬 초기화도 함께 진행된다. Godot 옵션을 생략하면 워크플로는 변경되지 않는다. 생성된 `.github/workflows/mimi-seed-godot.yml`을 검토하고 기본 브랜치에 병합한다. 같은 파일이 있으면 그대로 유지하고 내용이 다르면 중단한다. 기존 워크플로를 갱신할 때는 차이를 먼저 검토한다. 서명 정보에 접근하는 코드를 신뢰하는 관리자만 변경하도록 기본 브랜치를 보호한다.

## 2. 대상 플랫폼 설정

**Settings → Secrets and variables → Actions**에서 식별자는 **Variables**, 인증 정보는 **Secrets**에 저장소 단위로 등록한다. 바이너리 파일과 Apple 개인키는 각각 한 줄짜리 base64로 인코딩한다. 키·비밀번호·인증 설정 파일은 Git과 로그에 남기지 않는다.

| 대상 | 변수 | 빌드용 Secret | 업로드 시 추가할 Secret |
|---|---|---|---|
| Android | `ANDROID_PACKAGE_NAME`, 선택 사항인 `ANDROID_PRESET` | `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEY_ALIAS`, `ANDROID_KEYSTORE_PASSWORD` | 서비스 계정 JSON 원문을 담은 `PLAY_SERVICE_ACCOUNT_JSON` |
| iOS | `IOS_BUNDLE_ID`, `IOS_TEAM_ID`, 선택 사항인 `IOS_PRESET` | `IOS_P12_BASE64`, `IOS_P12_PASSWORD`, `IOS_PROFILE_BASE64` | App Store Connect 팀 API 키의 `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_PRIVATE_KEY_BASE64` |

- 식별자 변수가 없으면 선택한 내보내기 프리셋의 값을 사용한다. 값이 비었거나 예제 값이면 실제 식별자를 입력한다. 한 플랫폼에 프리셋이 여러 개면 사용할 이름을 정확히 지정한다. 프리셋이 없으면 러너에서 해당 빌드용으로 생성한다. 로컬 프리셋은 유지된다.
- Android는 앱의 업로드 키스토어를 사용하며 키와 저장소의 비밀번호가 같아야 한다. 업로드 시 등록된 패키지명을 사용하고 Play Console에서 서비스 계정에 테스트 출시 권한을 부여한다.
- iOS는 Apple Distribution 인증서와 개인키를 담은 암호화된 P12, 이에 맞는 App Store 프로비저닝 프로파일이 필요하다. App Store Connect에 앱을 등록하고 업로드 권한이 있는 API 키를 사용한다.
- 첫 업로드 전에 저장소 변수 `BUILD_NUMBER_BASE`를 대상 앱의 기존 빌드 번호 중 가장 큰 값으로 설정한다. 신규 앱은 0으로 설정한다. 업로드 시 이 값에 워크플로 실행 번호를 더한다. 사용자에게 보이는 표시 버전은 Godot에서 별도로 설정한다.

## 3. 점검과 빌드, 선택적 업로드

**Actions → Godot mobile → Run workflow**에서 기본 브랜치를 고른다. `android`, `ios`, `both` 중 하나를 선택하고 빌드만 하려면 **UPLOAD**를 끈다. CLI를 쓸 때는 아래에서 필요한 명령 한 줄을 선택한다.

| 목적 | 명령 |
|---|---|
| Android 서명용 Secret 이름 점검 | `npx mimi-seed@latest build doctor --platform android` |
| 양쪽 업로드용 Secret까지 점검 | `npx mimi-seed@latest build doctor --upload` |
| 업로드 없이 양쪽 빌드 | `npx mimi-seed@latest build --platform all` |
| Android 내부 테스트 업로드 | `npx mimi-seed@latest build --platform android --upload` |
| iOS TestFlight 전송 | `npx mimi-seed@latest build --platform ios --upload` |

점검 명령은 로컬 워크플로와 기본 브랜치의 파일을 비교하고 Secret 이름을 확인한다. 서명과 스토어 권한은 실제 실행 중 확인한다. 기본 브랜치의 코드로 빌드하므로 커밋하지 않은 변경은 포함되지 않는다. 실행 링크나 Actions 탭에서 각 작업의 결과를 확인한다. `godot-android` 또는 `godot-ios` 결과물은 3일 이내에 내려받는다. 업로드 후 Play Console에서 출시 상태를 확인하거나 Apple의 처리가 끝난 뒤 TestFlight에서 빌드를 확인하고 테스터를 초대한다.

## 4. 실패 복구와 맞춤 설정

실행 요청 시간이 초과되면 같은 커밋의 실행이 Actions에 있는지 먼저 확인한다. 한쪽만 실패했다면 스토어 접수 여부를 확인한 뒤 해당 플랫폼만 재시도한다. 기존 실행을 재시도하면 같은 번호를 쓰고 새로 요청하면 번호가 증가한다. 이미 접수된 업로드는 실행을 취소해도 철회되지 않는다.

네이티브 플러그인, 외부 에셋, 별도 서명 절차가 필요하면 프로젝트에서 생성된 워크플로를 수정한다. 수동 실행 입력 `PLATFORM`과 불리언 `UPLOAD`를 유지하고 업로드 기본값은 꺼 둔다. 상단의 `# mimi-seed:` 네 줄에는 플랫폼과 작업별로 필요한 저장소 Secret 이름을 공백으로 구분해 적는다. 다른 워크플로 파일을 선택하는 방법은 `npx mimi-seed@latest build --help`에서 확인한다. 업로드 전에는 해당 파일의 배포 대상을 검토한다.
