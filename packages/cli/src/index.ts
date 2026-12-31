// Mimi Seed CLI — 명령 라우터.
//
// 명령의 동작은 각 `src/<command>.ts` 에, 사용법(플래그 SSOT)은 `help.ts` 에 있다. 여기에는
// `switch` 와 몇 줄짜리 명령(status/logout/mcp)만 남긴다.

import kleur from "kleur";
import { deleteConfig, getEffectiveConfig } from "./config.js";
import { mcpCall } from "./mcp-client.js";
import { accountRows, accountStatus, connectAccount } from "./accounts.js";
import { cmdInit } from "./init.js";
import { cmdBuild } from "./build.js";
import { cmdDoctor } from "./doctor.js";
import { cmdCheck } from "./check.js";
import { cliActivity, cmdTelemetry } from "./telemetry.js";
import { cmdNotes } from "./notes.js";
import { cmdReview } from "./review.js";
import { cmdAuth } from "./auth.js";
import { cmdSetup } from "./setup.js";
import { cmdLang } from "./lang.js";
import { cmdCredentials } from "./credentials-cmd.js";
import { cmdFirebase, cmdAdmob, cmdGa4 } from "./cloud.js";
import { cmdDeploy } from "./deploy.js";
import { cmdRestart } from "./mcp-restart.js";
import { printMcpSetup, writeCodexMcpConfig, claudeMcpAddCommand } from "./mcp-config.js";
import { printCommandHelp, printHelp } from "./help.js";
import { runMcpBin } from "./mcp-bin.js";
import { catalog, t } from "./i18n.js";
import { consoleBaseProblem, type ConsoleUrlProblem } from "#core/console-url.js";
import { version as CLI_VERSION } from "../package.json";

// 이 파일에서만 쓰는 문구. 공통 문구(common.error 등)는 i18n.ts 의 t() 에 있다.
const M = catalog(
  {
    notConnected: "원격 기능에는 팀 콘솔 연결이 필요합니다. MIMI_SEED_WEB_BASE를 지정하고 mimi-seed init을 실행하세요.",
    statusTitle: "Mimi Seed 연결 상태",
    statusToken: (prefix: string, date: string) => `  토큰: ${prefix}…  (${date})`,
    statusEndpoint: (endpoint: string) => `  엔드포인트: ${endpoint}`,
    appList: "📋 앱 목록:",
    listFailed: (text: string) => "조회 실패: " + text,

    logoutDone: "✓ 로컬 설정 삭제 완료.",
    logoutRevoke: "웹에서 토큰 해지: /workspace/api-tokens",

    codexWritten: "✓ Codex MCP 설정 완료 (mimi-seed-remote, HTTP)",
    codexWriteWarn: "  ⚠ 토큰은 config 에 평문 저장하지 않습니다 — MIMI_SEED_TOKEN 환경변수에 PAT 를 넣어야 인증됩니다.",
    codexVerify: "Codex를 새로 열고 `/mcp` 또는 `codex mcp list`로 확인하세요.",
    codexTitle: "Codex MCP 등록",
    codexAuto: "자동 등록:",
    codexManual: "수동 등록 예시 (~/.codex/config.toml) — 토큰은 MIMI_SEED_TOKEN 환경변수로:",
    claudeTitle: "Claude Code MCP 등록 — 아래 한 줄을 그대로 실행하세요:",
    claudeWarn:
      "  ⚠ 실제 토큰이 포함된 명령입니다 (셸 히스토리에 남음). 토큰은 ~/.mimi-seed/config.json 에도 저장되어 있습니다.",
    webBaseIgnored: (problem: ConsoleUrlProblem) =>
      `⚠ MIMI_SEED_WEB_BASE 를 무시합니다: ${({
        invalid: "URL 형식이 아닙니다",
        retired: "종료된 공개 콘솔 주소입니다",
        "not-https": "https 가 아닙니다 (http 는 localhost 개발 서버만)",
        credentials: "URL 에 사용자 정보가 들어 있습니다",
        query: "? 나 # 를 포함할 수 없습니다",
        path: "팀 콘솔의 루트 주소만 받습니다 (예: https://console.example.com — 경로 없이)",
      } satisfies Record<ConsoleUrlProblem, string>)[problem]}. 원격 기능은 연결되지 않은 것으로 동작합니다.`,
  },
  {
    notConnected: "For remote commands, set MIMI_SEED_WEB_BASE to your team console and run mimi-seed init.",
    statusTitle: "Mimi Seed connection status",
    statusToken: (prefix: string, date: string) => `  Token: ${prefix}…  (${date})`,
    statusEndpoint: (endpoint: string) => `  Endpoint: ${endpoint}`,
    appList: "📋 Apps:",
    listFailed: (text: string) => "Lookup failed: " + text,

    logoutDone: "✓ Local config deleted.",
    logoutRevoke: "Revoke the token on the web: /workspace/api-tokens",

    codexWritten: "✓ Codex MCP configured (mimi-seed-remote, HTTP)",
    codexWriteWarn:
      "  ⚠ The token is NOT written to the config — set MIMI_SEED_TOKEN to your PAT so the remote authenticates.",
    codexVerify: "Reopen Codex and verify with `/mcp` or `codex mcp list`.",
    codexTitle: "Codex MCP registration",
    codexAuto: "Automatic:",
    codexManual: "Manual example (~/.codex/config.toml) — token via the MIMI_SEED_TOKEN env var:",
    claudeTitle: "Claude Code MCP registration — run this one line as-is:",
    claudeWarn:
      "  ⚠ This command contains the real token (it stays in your shell history). The token is also stored in ~/.mimi-seed/config.json.",
    webBaseIgnored: (problem: ConsoleUrlProblem) =>
      `⚠ Ignoring MIMI_SEED_WEB_BASE: ${({
        invalid: "it is not a URL",
        retired: "it is the retired public console",
        "not-https": "it is not https (http only for a localhost dev server)",
        credentials: "it contains user credentials",
        query: "it cannot contain ? or #",
        path: "only the team console's root address is accepted (e.g. https://console.example.com, no path)",
      } satisfies Record<ConsoleUrlProblem, string>)[problem]}. Remote features behave as not connected.`,
  },
);

function log(msg: string): void {
  process.stdout.write(msg + "\n");
}

async function cmdStatus(): Promise<void> {
  const cfg = await getEffectiveConfig();
  if (!cfg) {
    log(kleur.yellow(M().notConnected));
    process.exit(1);
  }
  log(kleur.bold(M().statusTitle));
  log(M().statusToken(cfg.prefix, cfg.createdAt.slice(0, 10)));
  log(M().statusEndpoint(cfg.endpoint));
  log("");
  log(M().appList);
  const r = await mcpCall(cfg.endpoint, cfg.token, "list_apps", {});
  if (r.isError) {
    log(kleur.red(M().listFailed(r.text)));
    process.exit(1);
  }
  for (const line of r.text.split("\n")) log("  " + line);
}

async function cmdLogout(): Promise<void> {
  await deleteConfig();
  log(kleur.green(M().logoutDone));
  log(kleur.dim(M().logoutRevoke));
}

async function cmdMcp(args: string[]): Promise<void> {
  const target = args[0] ?? "help";
  const cfg = await getEffectiveConfig();
  if (!cfg) {
    log(kleur.yellow(M().notConnected));
    process.exit(1);
  }

  if (target === "codex") {
    if (args.includes("--write")) {
      const configPath = await writeCodexMcpConfig(cfg);
      log(kleur.green(M().codexWritten));
      log(kleur.dim(`  ${configPath}`));
      log(kleur.dim(M().codexWriteWarn));
      log("");
      log(M().codexVerify);
      return;
    }
    log(kleur.bold(M().codexTitle));
    log("");
    log(M().codexAuto);
    log(kleur.cyan("  mimi-seed mcp codex --write"));
    log("");
    log(M().codexManual);
    log(`[mcp_servers.mimi-seed-remote]
url = "${cfg.endpoint}"
bearer_token_env_var = "MIMI_SEED_TOKEN"
enabled = true`);
    return;
  }

  if (target === "claude") {
    log(kleur.bold(M().claudeTitle));
    log(kleur.cyan(`  ${claudeMcpAddCommand(cfg)}`));
    log(kleur.dim(M().claudeWarn));
    return;
  }

  printMcpSetup(cfg);
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  const restArgs = process.argv.slice(3);

  // `mimi-seed --version` / `-v` / `version` — 버전만 찍고 0 으로 끝난다 (다른 인자는 보지 않는다).
  if (cmd === "--version" || cmd === "-v" || cmd === "version") {
    log(CLI_VERSION);
    return;
  }

  // 설정했는데 받아들이지 않은 콘솔 주소는 조용히 "미설정" 으로 바뀌면 안 된다 — status·doctor·init 이 이유 없이
  // "MIMI_SEED_WEB_BASE 를 지정하라" 고만 말했다. 어느 명령이든 한 번 이유를 알린다 (stderr — 출력 파싱을 깨지 않게).
  const webBaseProblem = consoleBaseProblem(process.env.MIMI_SEED_WEB_BASE);
  if (webBaseProblem) process.stderr.write(`${M().webBaseIgnored(webBaseProblem)}\n`);

  // 명령별 --help / -h. auth 는 cmdAuth 가 자체 상세 help 를 출력하므로 위임.
  if (cmd && cmd !== "auth" && (restArgs.includes("--help") || restArgs.includes("-h"))) {
    if (printCommandHelp(cmd)) return;
  }

  try {
    const finish = cmd === "deploy" && restArgs.includes("--dry-run") ? undefined : cliActivity(cmd);
    switch (cmd) {
      case "build":
        log(cmdBuild(restArgs));
        break;
      case "init":
        await cmdInit(restArgs);
        break;
      case "setup":
        await cmdSetup(restArgs);
        break;
      case "lang":
        await cmdLang(restArgs);
        break;
      case "credentials":
        await cmdCredentials(restArgs);
        break;
      case "accounts":
        for (const row of accountRows()) log(row);
        break;
      case "connect":
        log(connectAccount(restArgs));
        break;
      case "status":
        if (restArgs.includes("--remote") || !accountStatus(restArgs.includes("--local"))) await cmdStatus();
        break;
      case "doctor":
        await cmdDoctor(restArgs);
        break;
      case "check":
        await cmdCheck(restArgs);
        break;
      case "telemetry":
        cmdTelemetry(restArgs);
        break;
      case "notes":
        await cmdNotes(restArgs);
        break;
      case "review":
        await cmdReview(restArgs);
        break;
      case "auth":
        await cmdAuth(restArgs);
        break;
      case "firebase":
        await cmdFirebase(restArgs);
        break;
      case "admob":
        await cmdAdmob(restArgs);
        break;
      case "ga4":
        await cmdGa4(restArgs);
        break;
      case "sync":
        process.exitCode = await runMcpBin("mimi-seed-sync", restArgs);
        break;
      case "tools":
        process.exitCode = await runMcpBin("mimi-seed-tools", restArgs);
        break;
      case "deploy":
        await cmdDeploy(restArgs);
        break;
      case "mcp":
        await cmdMcp(restArgs);
        break;
      case "restart":
        await cmdRestart(restArgs);
        break;
      case "logout":
        await cmdLogout();
        break;
      case "--help":
      case "-h":
      case undefined:
        printHelp();
        break;
      default:
        log(kleur.red(t().common.unknownCommand(cmd)));
        printHelp();
        process.exit(1);
    }
    if (!process.exitCode) await finish?.();
  } catch (e) {
    log(kleur.red(t().common.error((e as Error).message)));
    if (process.env.DEBUG) log((e as Error).stack ?? "");
    process.exit(1);
  }
}

void main();
