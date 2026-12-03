// `mimi-seed auth ...` 서브명령 — 로컬 자격증명의 통합 front door.
// 실제 로직은 @yoonion/mimi-seed-mcp 의 mimi-seed-*-auth CLI들에 있고,
// 이 래퍼는 npx 로 호출해 stdio 그대로 패스스루한다 (mcp-bin.ts).
// 사용자가 mimi-seed 한 패키지만 알고 있어도 모든 인증 사이클을 돌릴 수 있게 해준다.
//
// 자격증명 **목록**은 여기 없다 — credentials.ts 레지스트리가 SSOT 다 (setup/doctor 와 공유).

import kleur from "kleur";
import { CREDENTIALS, credLabel, detectAll, hasSocialServerCredential, isSatisfied, type CredId } from "./credentials.js";
import { MCP_PKG, runMcpBin } from "./mcp-bin.js";
import { catalog, t } from "./i18n.js";

function log(msg: string): void {
  process.stdout.write(msg + "\n");
}

// 이 명령 전용 문구. 공통 문구는 i18n.ts 의 t() 에 있다.
const M = catalog(
  {
    help: `${kleur.bold("mimi-seed auth")} — 로컬 자격증명 인증/관리

${kleur.bold("Google OAuth (Firebase / AdMob / Play):")}
  ${kleur.cyan("mimi-seed auth login")}      브라우저로 로그인 (이미 있으면 자동 refresh 시도)
  ${kleur.cyan("mimi-seed auth status")}     현재 OAuth 토큰 상태
  ${kleur.cyan("mimi-seed auth refresh")}    refresh_token으로 갱신만 시도 (브라우저 X)
  ${kleur.cyan("mimi-seed auth logout")}     OAuth 토큰 삭제

${kleur.bold("플랫폼별 자격증명:")}
  ${kleur.cyan("mimi-seed auth appstore")}   App Store Connect API 키 (appstore.json)
  ${kleur.cyan("mimi-seed auth playstore")}  Play 서비스 계정 JSON 등록
  ${kleur.cyan("mimi-seed auth onestore")}   원스토어 IAP OAuth (onestore.json)
  ${kleur.cyan("mimi-seed auth bigquery")}   BigQuery 서비스 계정 (Crashlytics export 등)
  ${kleur.cyan("mimi-seed auth drive")}      Google Drive 서비스 계정 (공유 폴더·공유 드라이브 업로드)

${kleur.bold("빌드 / 마케팅:")}
  ${kleur.cyan("mimi-seed auth social")}     YouTube · Facebook · Instagram · Threads · TikTok 한 번에 (연결된 건 건너뜀)
  ${kleur.cyan("mimi-seed auth meta")}       Facebook · Instagram · Threads 한 번에
  ${kleur.cyan("mimi-seed auth jenkins")}    Jenkins 연결 (jenkins.json)
  ${kleur.cyan("mimi-seed auth ci")}         GitHub Actions / GitLab CI (ci.json)
  ${kleur.cyan("mimi-seed auth googleads")}  Google Ads (google-ads.json)
  ${kleur.cyan("mimi-seed auth facebook")}   Facebook 페이지
  ${kleur.cyan("mimi-seed auth instagram")}  Instagram
  ${kleur.cyan("mimi-seed auth threads")}    Threads (내 Meta 앱 브라우저 로그인 · 팀 브로커 · 토큰)
  ${kleur.cyan("mimi-seed auth tiktok")}     TikTok Business Organic API
  ${kleur.dim("  Instagram/Threads: --profile <id>로 특정 소셜 프로필 저장/갱신. Instagram/Threads 수동 토큰 입력은 --manual-token, 저장된 Meta 앱 변경은 --reset-app")}

${kleur.bold("전체 상태:")}
  ${kleur.cyan("mimi-seed auth status --all")}  모든 자격증명 보유 여부 한눈에

${kleur.bold("한 번에 다 연결:")}
  ${kleur.cyan("mimi-seed setup")}             안내를 따라가며 순서대로 연결 (권장)

${kleur.bold("login 옵션:")}
  --domains <ids>  요청할 권한 도메인만 선택 (쉼표 구분, 예: ga4,googleads — 기존 권한 유지)
  --no-browser     URL 자동 오픈 안 함 (직접 복붙)
  --timeout <초>   콜백 대기 시간 (기본 600)
  --force          기존 토큰 무시하고 강제 재로그인

${kleur.dim(`내부적으로 ${MCP_PKG} 의 mimi-seed-*-auth CLI를 호출합니다.`)}`,
    connectAll: "\n  한 번에 연결: mimi-seed setup",
    socialChecklist: "  처음이면 먼저 준비할 것: https://github.com/jeonghwanko/mimi-seed-sdk/blob/main/docs/user-guide/social-setup-checklist.ko.md",
  },
  {
    help: `${kleur.bold("mimi-seed auth")} — local credential setup

${kleur.bold("Google OAuth (Firebase / AdMob / Play):")}
  ${kleur.cyan("mimi-seed auth login")}      sign in via browser (refreshes an existing token if it can)
  ${kleur.cyan("mimi-seed auth status")}     current OAuth token status
  ${kleur.cyan("mimi-seed auth refresh")}    refresh only, using refresh_token (no browser)
  ${kleur.cyan("mimi-seed auth logout")}     delete the OAuth token

${kleur.bold("Per-platform credentials:")}
  ${kleur.cyan("mimi-seed auth appstore")}   App Store Connect API key (appstore.json)
  ${kleur.cyan("mimi-seed auth playstore")}  register a Play service-account JSON
  ${kleur.cyan("mimi-seed auth onestore")}   ONE store IAP OAuth (onestore.json)
  ${kleur.cyan("mimi-seed auth bigquery")}   BigQuery service account (Crashlytics export, etc.)
  ${kleur.cyan("mimi-seed auth drive")}      Google Drive service account (uploads to shared folders / drives)

${kleur.bold("Build / marketing:")}
  ${kleur.cyan("mimi-seed auth social")}     YouTube · Facebook · Instagram · Threads · TikTok in one flow (skips connected ones)
  ${kleur.cyan("mimi-seed auth meta")}       Facebook · Instagram · Threads in one flow
  ${kleur.cyan("mimi-seed auth jenkins")}    Jenkins connection (jenkins.json)
  ${kleur.cyan("mimi-seed auth ci")}         GitHub Actions / GitLab CI (ci.json)
  ${kleur.cyan("mimi-seed auth googleads")}  Google Ads (google-ads.json)
  ${kleur.cyan("mimi-seed auth facebook")}   Facebook Page
  ${kleur.cyan("mimi-seed auth instagram")}  Instagram
  ${kleur.cyan("mimi-seed auth threads")}    Threads (own Meta app browser login · team broker · token)
  ${kleur.cyan("mimi-seed auth tiktok")}     TikTok Business Organic API
  ${kleur.dim("  Instagram/Threads: use --profile <id> to save or refresh a named social profile. Instagram/Threads manual tokens: --manual-token; change the saved Meta app: --reset-app")}

${kleur.bold("Everything at a glance:")}
  ${kleur.cyan("mimi-seed auth status --all")}  which credentials you have

${kleur.bold("Connect them all in one pass:")}
  ${kleur.cyan("mimi-seed setup")}             guided, one credential at a time (recommended)

${kleur.bold("login options:")}
  --domains <ids>  request only these permission domains (comma-separated, e.g. ga4,googleads — prior grants are kept)
  --no-browser     don't open the URL automatically (paste it yourself)
  --timeout <sec>  how long to wait for the callback (default 600)
  --force          ignore the existing token and sign in again

${kleur.dim(`Under the hood this calls the mimi-seed-*-auth CLIs from ${MCP_PKG}.`)}`,
    connectAll: "\n  Connect everything at once: mimi-seed setup",
    socialChecklist: "  First time? What to prepare first: https://github.com/jeonghwanko/mimi-seed-sdk/blob/main/docs/user-guide/social-setup-checklist.md",
  },
);

/** `mimi-seed auth social` 이 다루는 게시 채널 — 순서는 setup 계획(planSetup)이 정한다. */
export const SOCIAL_CREDENTIALS = ["youtube", "facebook", "instagram", "threads", "tiktok"] as const satisfies readonly CredId[];

function printAuthHelp(): void {
  log(M().help);
}

function printAllCredStatus(): void {
  log(kleur.bold(t().auth.statusTitle + "  ") + kleur.dim("(~/.mimi-seed)"));
  const detected = detectAll();
  for (const spec of CREDENTIALS) {
    const d = detected.get(spec.id)!;
    const mark = d.freshness === "expired"
      ? kleur.red("✗")
      : d.freshness === "expiring"
        ? kleur.yellow("!")
      : d.present
        ? kleur.green("✓")
      : isSatisfied(spec, detected)
        ? kleur.yellow("~") // 폴백(OAuth 등)으로 동작은 하는 상태
        : spec.requirement === "optional"
          ? kleur.dim("·")
          : kleur.red("✗");
    const tail = d.freshness === "expired"
      ? kleur.red(`${t().setup.tokenExpired} → ${spec.fix}`)
      : d.freshness === "expiring"
        ? kleur.yellow(`${t().setup.tokenExpiring(d.daysRemaining ?? 0)} → ${spec.fix}`)
        : d.present
          ? kleur.dim(d.detail ?? "")
          : kleur.dim(`→ ${spec.fix}`);
    log(`  ${mark} ${credLabel(spec).padEnd(24)} ${tail}`);
  }
  log(kleur.dim(M().connectAll));
}

export async function cmdAuth(args: string[]): Promise<void> {
  const sub = args[0];
  const rest = args.slice(1);

  if (sub === "--help" || sub === "-h" || sub === "help") {
    printAuthHelp();
    return;
  }

  // status --all: 전체 자격증명 파일 존재/만료 추정 상태 요약 (네트워크 호출 없음)
  if (sub === "status" && rest.includes("--all")) {
    printAllCredStatus();
    return;
  }

  // 자격증명별 셋업 CLI 위임 (각자 별도 bin — 쓰기·검증은 mcp-server 가 소유한다)
  if (sub === "appstore") return void exitWith(await runMcpBin("mimi-seed-appstore-auth", rest));
  if (sub === "playstore") return void exitWith(await runMcpBin("mimi-seed-playstore-auth", rest));
  if (sub === "onestore") return void exitWith(await runMcpBin("mimi-seed-onestore-auth", rest));
  if (sub === "bigquery") return void exitWith(await runMcpBin("mimi-seed-bigquery-auth", rest));
  if (sub === "drive") return void exitWith(await runMcpBin("mimi-seed-drive-auth", rest));
  if (sub === "jenkins") return void exitWith(await runMcpBin("mimi-seed-jenkins-auth", rest));
  if (sub === "googleads") return void exitWith(await runMcpBin("mimi-seed-googleads-auth", rest));
  // 소셜 서버 도구의 자격증명 — 연결에 성공하면 그 도구가 사는 별도 MCP 서버 등록법을 덧붙인다.
  // rest 를 넘겨야 --profile 이 전달된다 (세 Meta 플랫폼이 같은 프로필 스토어를 쓴다).
  if (sub === "meta") return void exitWith(await runSocialBin("mimi-seed-social-auth", ["all", ...rest]));
  if (sub === "facebook") return void exitWith(await runSocialBin("mimi-seed-social-auth", ["facebook", ...rest]));
  if (sub === "instagram") return void exitWith(await runSocialBin("mimi-seed-social-auth", ["instagram", ...rest]));
  if (sub === "threads") return void exitWith(await runSocialBin("mimi-seed-social-auth", ["threads", ...rest]));
  if (sub === "tiktok") return void exitWith(await runSocialBin("mimi-seed-tiktok-business-auth", rest));

  // 소셜 게시 채널 전부 — 별도 마법사를 두지 않고 setup 마법사를 그 범위로 좁혀 돌린다(연결된 건 건너뛰고,
  // 만료·만료 임박 토큰은 다시 연결한다). 각 항목의 쓰기·검증은 여전히 그 자격증명을 소유한 mcp-server bin 이 한다.
  // `--reconnect youtube,threads` 처럼 setup 플래그를 그대로 넘길 수 있다.
  if (sub === "social") {
    // 오래 걸리는 건 각 플랫폼 콘솔에서 하는 준비다 — 마법사를 시작하기 전에 그 목록을 가리킨다.
    log(kleur.dim(M().socialChecklist));
    // 소셜 서버 등록 안내는 setup 이 끝에 찍는다 (--only 에 소셜 서버 자격증명이 있으면).
    const { cmdSetup } = await import("./setup.js");
    await cmdSetup(["--only", SOCIAL_CREDENTIALS.join(","), ...rest]);
    return;
  }

  // CI(ci.json)는 CLI 가 직접 소유하는 유일한 자격증명 — setup 마법사의 항목 하나만 돌린다.
  if (sub === "ci") {
    const { cmdSetup } = await import("./setup.js");
    await cmdSetup(["--only", "github,gitlab", "--reconnect", "github,gitlab"]);
    return;
  }

  // 기본 Google OAuth (mimi-seed-auth)
  // `mimi-seed auth --domains ga4` 처럼 서브명령 없이 플래그부터 시작하면 login 으로 위임.
  if (sub?.startsWith("--")) {
    return void exitWith(await runMcpBin("mimi-seed-auth", args));
  }
  let mcpArgs: string[];
  switch (sub) {
    case undefined:
    case "login":
      mcpArgs = rest;
      break;
    case "status":
      mcpArgs = ["--status", ...rest];
      break;
    case "refresh":
      mcpArgs = ["--refresh", ...rest];
      break;
    case "logout":
      mcpArgs = ["--logout", ...rest];
      break;
    default:
      log(kleur.red(t().auth.unknownSub(sub ?? "")));
      printAuthHelp();
      process.exit(1);
  }

  exitWith(await runMcpBin("mimi-seed-auth", mcpArgs));
}

async function runSocialBin(bin: Parameters<typeof runMcpBin>[0], args: string[]): Promise<number> {
  const code = await runMcpBin(bin, args);
  // 성공했거나, 실패했어도 소셜 서버 자격증명이 하나라도 저장돼 있으면 알린다 — 그 게시 도구는 소셜 서버에 있다.
  // (`meta` 는 세 플랫폼이 다 돼야 0 이라, 일부만 연결된 경우가 여기 걸린다.)
  if (code === 0 || hasSocialServerCredential(detectAll())) log(kleur.dim(t().setup.socialServer));
  return code;
}

function exitWith(code: number): void {
  if (code !== 0) process.exit(code);
}
