import { catalog } from "./i18n.js";

export function log(msg: string): void {
  process.stdout.write(msg + "\n");
}

// 이 명령 전용 문구. 공통 문구(setup/doctor/auth)는 i18n.ts 의 `t()` 에 있다.
export const M = catalog(
  {
    missingValue: (option: string) => `${option} 뒤에 값을 입력하세요.`,
    unknownOption: (option: string) => `알 수 없는 deploy 옵션: ${option}`,
    invalidPlatform: "--platform은 android 또는 ios여야 합니다.",
    invalidCi: "올바른 --ci 프로바이더를 지정하세요.",
    invalidVersion: "--version-code는 허용 범위의 양의 정수여야 합니다.",
    multipleSetup: "setup 명령은 하나만 선택하세요.",
    drySetup: "--dry-run과 setup을 함께 실행할 수 없습니다.",
    // Jenkins / 빌드
    jenkinsTriggerFailed: (status: number, body: string) => `Jenkins 트리거 실패 ${status}: ${body}`,
    buildStatusFailed: (status: number) => `빌드 상태 조회 실패 ${status}`,
    jenkinsConnErrorFatal: "Jenkins 연결 오류 3회 연속 — 네트워크를 확인하세요",
    jenkinsConnErrorRetry: (n: number) => `Jenkins 조회 일시 오류 (${n}회), 최대 5분간 재시도...`,
    buildRunning: "빌드 진행 중",
    unknownBuildResult: "빌드 결과를 확인할 수 없습니다. 재시도 전에 CI에서 상태를 확인하세요.",
    buildTimeout: (minutes: number) => `Jenkins 대기 시간 ${minutes}분이 지났습니다. 작업이 계속 진행 중일 수 있습니다.`,
    invalidWatch: "실행 조회에는 --local --ci jenkins --platform ios 또는 android와 --watch-jenkins <실행 번호|pending>만 사용하세요.",
    watchHint: (platform: string, n: number) =>
      `같은 프로젝트에서 기존 실행만 다시 확인하세요. mimi-seed deploy --local --ci jenkins --platform ${platform} --watch-jenkins ${n}`,

    // 서버 스트림
    serverDeployFailed: (status: number, body: string) => `서버 배포 실패 ${status}: ${body}`,
    noSseStream: "SSE 스트림 없음",
    malformedSse: "서버 배포 응답이 올바르지 않습니다. 웹 콘솔에서 배포 상태를 확인하세요.",
    incompleteSse: "서버 배포 응답이 완료 전에 끊겼습니다. 웹 콘솔에서 배포 상태를 확인하세요.",
    deploymentLink: (url: string) => `  웹 배포 기록: ${url}`,
    runId: (id: string) => `  배포 ID: ${id}`,
    prepared: (id: string) => `배포 준비 완료. 제출하려면 mimi-seed deploy --resume ${id} --yes`,
    invalidResume: "--resume은 --skip-build, --prepare-only, --dry-run과 함께 사용할 수 없습니다.",
    resumeNotReady: "준비 완료 상태의 배포만 재개할 수 있습니다.",
    runMismatch: "기존 배포 기록의 앱 또는 플랫폼이 현재 요청과 다릅니다.",
    ciProviderMismatch: "선택한 --ci와 저장된 CI 제공자가 다릅니다. CI 설정을 확인하세요.",

    // CI provider 설정 프롬프트
    githubSetupTitle: "GitHub Actions 설정",
    gitlabSetupTitle: "GitLab CI 설정",
    githubTokenPrompt: "  GitHub Personal Access Token (repo+workflow 스코프): ",
    gitlabTokenPrompt: "  GitLab Personal Access Token: ",
    githubOwnerPrompt: "  Owner (org/user): ",
    gitlabOwnerPrompt: "  Namespace/group: ",
    repoPrompt: "  Repo 이름 (경로 없이): ",
    githubHostPrompt: "  GitHub Enterprise host (선택, 엔터=github.com): ",
    gitlabHostPrompt: "  GitLab self-hosted URL (선택, 엔터=gitlab.com): ",
    githubSaved: "✅ GitHub Actions 설정 저장됨 → ~/.mimi-seed/ci.json",
    gitlabSaved: "✅ GitLab CI 설정 저장됨 → ~/.mimi-seed/ci.json",

    noCiConfig:
      "CI 설정 없음. 다음 중 하나 실행:\n" +
      "  • mimi-seed deploy setup-jenkins\n" +
      "  • mimi-seed deploy setup-github\n" +
      "  • mimi-seed deploy setup-gitlab",

    // GitHub / GitLab 빌드
    workflowRequired: "--workflow 필요 (예: --workflow deploy.yml)",
    ghTrigger: (workflow: string, ref: string) => `🔨 GitHub Actions 트리거: ${workflow} @ ${ref}`,
    ghRunIdFailed: "GitHub Actions run_id 조회 실패. 잠시 후 ci_list_recent_builds 로 확인하세요.",
    ghRunId: (id: number, url: string) => `  Run ID: ${id} → ${url}`,
    glTrigger: (ref: string) => `🔨 GitLab Pipeline 트리거: ${ref}`,
    glPipelineId: (id: number, url: string) => `  Pipeline ID: ${id} → ${url}`,
    waitingForCompletion: "  완료 대기 중...",
    buildSucceeded: (n: number) => `✅ 빌드 #${n} 성공`,
    buildEnded: (result: string) => `빌드 종료: ${result}`,
    alreadyBuiltHint: (versionCode: string, platform: string) =>
      `  빌드가 이미 완료됐다면: mimi-seed deploy --skip-build --version-code ${versionCode} --platform ${platform}`,

    // cmdDeploy
    noAccount: "원격 배포는 MIMI_SEED_WEB_BASE 설정 후 mimi-seed init으로 연결하세요. 콘솔 없이 배포하려면 --app 대신 --local을 사용하세요.",
    localOptions: "로컬 배포 옵션을 확인하세요. --skip-build는 --release와 함께, --apply-assets는 --skip-build --yes와 함께 사용하세요. 원격 앱·재개·노트 옵션은 제외하세요.",
    localTarget: "로컬 빌드 대상이 불명확합니다. --local --ci <provider>로 지정하거나 프로젝트에 Jenkins 잡을 설정하세요.",
    localDone: (platform: string, code: number) => `CI 완료 (${platform}, 요청 빌드 ${code}). 스토어 처리를 확인한 뒤 mimi-seed deploy --platform ${platform} --skip-build --release <version> 으로 공지와 이미지를 검토하세요. 정식 출시는 별도입니다.`,
    localAssetsFailed: "스토어 자료 점검 또는 반영 실패. 재시도 전에 스토어에서 적용 상태를 확인하세요.",
    title: (platform: string) => `mimi-seed deploy — ${platform}`,
    dryRunNotice: "  [dry-run 모드] 실제 배포하지 않습니다",
    ciLine: (kind: string) => `  CI: ${kind}`,
    noJenkinsConfig:
      "Jenkins 설정 없음. `mimi-seed deploy setup-jenkins` 로 설정하거나 --skip-build 사용.",
    jenkinsTrigger: (job: string) => `🔨 Jenkins 빌드 트리거: ${job}`,
    noQueueItem: "  ⚠ Queue item ID를 가져오지 못했습니다. 빌드는 시작됐을 수 있습니다.",
    queueItem: (id: string) => `  Queue item: ${id}`,
    waitingForBuildNumber: "  빌드 번호 대기 중...",
    noBuildNumber: "  빌드 번호를 확인하지 못했습니다. 재시도 전에 Jenkins 대기열과 실행 결과를 확인하세요.",
    buildStarted: (n: number) => `  빌드 #${n} 시작됨. 완료 대기 중...`,
    buildFailed: (result: string) => `빌드 실패: ${result}`,
    jenkinsLink: (url: string) => `  Jenkins: ${url}`,
    explicitApproval: "실제 CI 실행·배포에는 --yes 승인이 필요합니다.",
    noProviderConfig: (kind: string) => `${kind} 설정이 없습니다. setup-${kind} 실행.`,
    versionCodeUnknown: "versionCode를 알 수 없습니다. --version-code <N> 으로 지정하세요.",
    noAppId: "appId를 확인할 수 없습니다. --app <id> 로 지정하거나 `mimi-seed init` 으로 앱 등록.",

    pipelineStarting: "📡 서버 배포 파이프라인 시작...",
    done: "배포 파이프라인 완료. 웹 콘솔에서 상태를 확인하세요.",
  },
  {
    missingValue: (option: string) => `Missing value: ${option}`,
    unknownOption: (option: string) => `Unknown deploy option: ${option}`,
    invalidPlatform: "--platform must be android or ios.",
    invalidCi: "Specify a valid --ci provider.",
    invalidVersion: "--version-code must be a positive integer within the allowed range.",
    multipleSetup: "Choose one setup command.",
    drySetup: "--dry-run cannot run setup.",
    // Jenkins / build
    jenkinsTriggerFailed: (status: number, body: string) =>
      `Jenkins trigger failed ${status}: ${body}`,
    buildStatusFailed: (status: number) => `Failed to fetch build status ${status}`,
    jenkinsConnErrorFatal: "Jenkins connection failed 3 times in a row — check your network",
    jenkinsConnErrorRetry: (n: number) => `Temporary Jenkins error (${n}), retrying for up to five minutes...`,
    buildRunning: "Build running",
    unknownBuildResult: "Could not confirm the build result. Check CI before retrying.",
    buildTimeout: (minutes: number) => `Stopped waiting after ${minutes} minutes. Jenkins may still be running.`,
    invalidWatch: "Use --watch-jenkins <number|pending> only with --local --ci jenkins --platform ios or android.",
    watchHint: (platform: string, n: number) =>
      `Watch the existing run from the same project. mimi-seed deploy --local --ci jenkins --platform ${platform} --watch-jenkins ${n}`,

    // Server stream
    serverDeployFailed: (status: number, body: string) =>
      `Server deploy failed ${status}: ${body}`,
    noSseStream: "No SSE stream",
    malformedSse: "Invalid server deploy response. Check the deployment in the web console.",
    incompleteSse: "The server deploy response ended before completion. Check the deployment in the web console.",
    deploymentLink: (url: string) => `  Web deployment record: ${url}`,
    runId: (id: string) => `  Deployment ID: ${id}`,
    prepared: (id: string) => `Deployment ready. Submit with mimi-seed deploy --resume ${id} --yes`,
    invalidResume: "--resume cannot be combined with --skip-build, --prepare-only, or --dry-run.",
    resumeNotReady: "Only a ready deployment can be resumed.",
    runMismatch: "The saved deployment app or platform differs from this request.",
    ciProviderMismatch: "Selected --ci differs from the configured CI provider. Check the CI configuration.",

    // CI provider setup prompts
    githubSetupTitle: "GitHub Actions setup",
    gitlabSetupTitle: "GitLab CI setup",
    githubTokenPrompt: "  GitHub Personal Access Token (repo+workflow scopes): ",
    gitlabTokenPrompt: "  GitLab Personal Access Token: ",
    githubOwnerPrompt: "  Owner (org/user): ",
    gitlabOwnerPrompt: "  Namespace/group: ",
    repoPrompt: "  Repo name (without the path): ",
    githubHostPrompt: "  GitHub Enterprise host (optional, Enter = github.com): ",
    gitlabHostPrompt: "  GitLab self-hosted URL (optional, Enter = gitlab.com): ",
    githubSaved: "✅ GitHub Actions config saved → ~/.mimi-seed/ci.json",
    gitlabSaved: "✅ GitLab CI config saved → ~/.mimi-seed/ci.json",

    noCiConfig:
      "No CI configured. Run one of:\n" +
      "  • mimi-seed deploy setup-jenkins\n" +
      "  • mimi-seed deploy setup-github\n" +
      "  • mimi-seed deploy setup-gitlab",

    // GitHub / GitLab build
    workflowRequired: "--workflow is required (e.g. --workflow deploy.yml)",
    ghTrigger: (workflow: string, ref: string) =>
      `🔨 Triggering GitHub Actions: ${workflow} @ ${ref}`,
    ghRunIdFailed:
      "Could not resolve the GitHub Actions run_id. Check with ci_list_recent_builds in a moment.",
    ghRunId: (id: number, url: string) => `  Run ID: ${id} → ${url}`,
    glTrigger: (ref: string) => `🔨 Triggering GitLab Pipeline: ${ref}`,
    glPipelineId: (id: number, url: string) => `  Pipeline ID: ${id} → ${url}`,
    waitingForCompletion: "  Waiting for it to finish...",
    buildSucceeded: (n: number) => `✅ Build #${n} succeeded`,
    buildEnded: (result: string) => `Build ended: ${result}`,
    alreadyBuiltHint: (versionCode: string, platform: string) =>
      `  If the build already finished: mimi-seed deploy --skip-build --version-code ${versionCode} --platform ${platform}`,

    // cmdDeploy
    noAccount: "For remote deployment set MIMI_SEED_WEB_BASE and run mimi-seed init. Use --local instead of --app to deploy without a console.",
    localOptions: "Check local options. Use --skip-build with --release and --apply-assets with --skip-build --yes. Omit remote app, resume and note options.",
    localTarget: "Ambiguous local build target. Select --local --ci <provider> or configure a project Jenkins job.",
    localDone: (platform: string, code: number) => `CI finished (${platform}, requested build ${code}). Verify store processing, then review notes and images with mimi-seed deploy --platform ${platform} --skip-build --release <version>. Production release is separate.`,
    localAssetsFailed: "Store asset check or update failed. Check the store before retrying.",
    title: (platform: string) => `mimi-seed deploy — ${platform}`,
    dryRunNotice: "  [dry-run] nothing will actually be deployed",
    ciLine: (kind: string) => `  CI: ${kind}`,
    noJenkinsConfig:
      "Jenkins is not configured. Run `mimi-seed deploy setup-jenkins`, or use --skip-build.",
    jenkinsTrigger: (job: string) => `🔨 Triggering Jenkins build: ${job}`,
    noQueueItem: "  ⚠ Could not read the queue item ID. The build may have started anyway.",
    queueItem: (id: string) => `  Queue item: ${id}`,
    waitingForBuildNumber: "  Waiting for the build number...",
    noBuildNumber:
      "  Could not confirm the build number. Check the Jenkins queue and build results before retrying.",
    buildStarted: (n: number) => `  Build #${n} started. Waiting for it to finish...`,
    buildFailed: (result: string) => `Build failed: ${result}`,
    jenkinsLink: (url: string) => `  Jenkins: ${url}`,
    explicitApproval: "Real CI execution and deployment require explicit --yes approval.",
    noProviderConfig: (kind: string) => `${kind} is not configured. Run setup-${kind}.`,
    versionCodeUnknown: "Unknown versionCode. Pass it with --version-code <N>.",
    noAppId:
      "Could not resolve the appId. Pass --app <id>, or register the app with `mimi-seed init`.",

    pipelineStarting: "📡 Starting the server deploy pipeline...",
    done: "Deploy pipeline complete. Check its status in the web console.",
  },
);
