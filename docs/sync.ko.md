# 스토어 자료와 모바일 설정을 Git에서 관리하기

[English](sync.md)

## 프로젝트 설정

게임 루트에 `mimi-sync.json`을 만들고 사용하는 대상만 남긴다. 예시의 앱, 언어, 버전, 스트림을 실제 값으로 바꾸고 그 폴더에서 실행한다. 프로젝트 자료는 비공개 저장소에서 관리하고 인증 정보는 [로컬 자격증명 저장소](credentials.ko.md)에 둔다.

```json
{
  "targets": [
    { "id": "play-ko", "service": "playstore", "packageName": "com.example.app", "locale": "ko-KR", "images": ["icon", "featureGraphic", "phoneScreenshots"] },
    { "id": "ios-ko", "service": "appstore", "appId": "123456789", "version": "1.0.0", "locale": "ko", "images": ["APP_IPHONE_67"] },
    { "id": "ads-android", "service": "admob", "accountId": "pub-123", "appId": "ca-app-pub-123~456" },
    { "id": "firebase-ios", "service": "firebase", "projectId": "my-app-prod", "appId": "1:123:ios:abc" },
    { "id": "analytics-ios", "service": "ga4", "propertyId": "123", "streamId": "456" }
  ]
}
```

소문자로 시작하는 ID마다 폴더 하나를 사용한다. 버전이나 대상이 달라지면 새 ID를 준다. 한 설정에서 같은 대상을 중복 지정할 수 없다. 언어별로 ID를 분리할 수 있다. 문구만 관리할 때는 `images`를 생략한다. AdMob, Firebase, GA4는 선택적으로 로컬 Google `profile`을 지정한다. Play는 프로젝트 계정 연결 또는 기존 Play 인증을, Apple은 App Store Connect 인증을 사용한다.

## 변경 검토

```sh
mimi-seed sync pull
# mimi-sync/play-ko/state.json의 fields를 수정한 뒤 차이를 검토한다.
mimi-seed sync diff
mimi-seed sync apply --approve <sha256> --yes
```

가장 최근 미리보기에서 받은 승인값을 사용한다. 대상 선택과 덮어쓰기 옵션은 `mimi-seed sync --help`에서 확인한다. 승인 없이 apply를 실행하면 미리보기만 나온다. 검증 후 설정 파일, 최신 상태와 이미지를 함께 커밋하고 이전 버전은 Git 이력에서 찾는다. 명령은 Git 커밋이나 푸시를 실행하지 않는다.

## 변경 가능 범위

| 대상 | 편집할 수 있는 항목 | 제한 |
|---|---|---|
| Play | 제목, 짧은 설명, 상세 설명, 선택한 이미지 그룹 | 뒤에 추가하면 기존 이미지를 유지한다. 기존 이미지를 바꾸면 Play 편집 세션에서 그룹 전체를 교체한다. 개수는 줄일 수 없다. 저장과 함께 심사에 전송될 수 있다. 조회를 포함해 같은 앱의 다른 편집 세션과 동시에 실행하지 않는다. |
| App Store | 이름, 부제, 설명, 키워드, 프로모션, 업데이트 문구와 스크린샷 추가 | 쓰려면 편집 가능한 iOS 버전이 필요하다. 앱 정보는 여러 버전에서 공유한다. 기존 스크린샷 순서 변경과 교체는 지원하지 않는다. 다운로드 이미지는 Apple이 제공하는 변환본이다. |
| AdMob | `createUnits`에 생성 요청 추가 | 기존 단위, 보상과 앱 이름은 조회만 한다. 생성에는 베타 API 접근 권한이 필요하다. |
| Firebase | 앱 표시 이름 | 활성 Android 또는 iOS 앱만 변경한다. 인증용 설정 파일은 내보내지 않는다. |
| GA4 | 스트림 표시 이름 | 지정한 속성의 스트림 하나만 관리한다. 같은 속성의 다른 게임은 제외한다. |

보상형 단위는 배열에 다음 객체를 추가한다. 생성 결과를 확인하면 요청을 비운다.

```json
{"displayName":"Energy","adFormat":"REWARDED","rewardSettings":{"unitType":"Energy","unitAmount":"5"}}
```

`base`, `target`, `observed`는 그대로 둔다. 이미지를 추가할 때는 `images`의 해당 배열에 다음 파일명을 넣고 `state.json` 옆에 파일을 둔다. 예를 들어 `phoneScreenshots-01.png`처럼 두 자리 연속 번호와 PNG 또는 JPG를 쓴다. 관리 폴더에는 관련 없는 파일을 넣지 않는다. 지원 그룹은 [대상 스키마](../packages/mcp-server/src/sync/model.ts)에서 확인한다.

## 복구

pull, 승인된 apply, Play 조회는 프로젝트에 잠금을 건다. `sync_in_progress`가 나오면 다른 명령이 끝날 때까지 기다린다. 비정상 종료 후에는 같은 작업 폴더에서 실행 중인 동기화가 없는지 확인하고 빈 `mimi-sync/.lock` 폴더만 지운다. 다른 작업 폴더나 컴퓨터에는 잠금이 적용되지 않는다.

Apple 스크린샷 목록이 불완전하면 동기화를 중단한다. 스크린샷을 업로드하거나 AdMob 광고 단위를 생성한 뒤에는 응답의 ID를 다시 조회한 결과와 대조한다. 검증이 실패하면 중복 생성을 피하도록 재시도 전에 콘솔을 확인한다.

출력은 JSON이다. 차단된 미리보기는 종료 코드 2, 입력이나 실행 오류는 1이다. 원격이 바뀌면 내 수정본을 따로 보관하고 새로 가져온다. pull은 기본적으로 로컬 수정을 보호한다. 강제 갱신은 관리 중인 수정을 덮어쓴다. 대상 변경에는 새 폴더를 사용한다.

apply는 쓰기 전에 로컬과 원격을 검토한 계획과 대조하며 반영 후 각 대상을 다시 읽는다. 여러 서비스나 Apple의 여러 요청을 한 번에 되돌릴 수 없다. 실패하면 `completed`와 실패 대상 및 새 diff를 확인한 후 재시도한다. Apple 이미지 처리가 늦으면 App Store Connect에서 추가 결과를 확인한 뒤 갱신한다. 출시 노트와 빌드 선택은 [배포 절차](user-guide/deploy.ko.md)에서 관리한다.
