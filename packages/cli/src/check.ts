import fs from "node:fs";
import path from "node:path";
import kleur from "kleur";
import { getEffectiveConfig } from "./config.js";
import { renderReleaseDoctor } from "#core/checks/release-doctor-render.js";
import { scanReleaseDoctor } from "#core/checks/release-doctor.js";
import { catalog } from "./i18n.js";
import { countCommits, DEFAULT_NOTES_LIMIT, MAX_NOTES_LIMIT, getLatestTag, hasUncommittedChanges, isGitRepo, resolveCommit } from "./git.js";
import { mcpCall } from "./mcp-client.js";
import { resolveLang } from "#core/lang.js";
import { cliActivity, telemetryNotice, usageRun } from "./telemetry.js";

// 이 명령 전용 문구. 공통 문구(setup/doctor/auth)는 i18n.ts 의 `t()` 에 있다.
const M = catalog(
  {
    noAccount: "원격 기능은 MIMI_SEED_WEB_BASE를 팀 콘솔 주소로 설정하고 `mimi-seed init`으로 연결하세요.\n",
    missingOptionValue: (option: string) => `${option} 뒤에 값을 입력하세요.`,
    unknownOption: (option: string) => `알 수 없는 check 옵션: ${option}`,
    unexpectedArgument: (value: string) => `예상하지 않은 check 인자: ${value}`,
    localAppConflict: "--app은 원격 검사 전용이므로 --local, --path, --json과 함께 사용할 수 없습니다.\n",
    localFailed: (message: string) => `Release Doctor 실행 실패: ${message}\n`,
    title: "mimi-seed check — 출시 전 점검\n\n",
    localNext: "\n스토어 검사 연결: npx mimi-seed init\nCI에서 반복 검사: npx mimi-seed check --local --fail-on-blocker\n",
    localNextDevEngines: (command: string) =>
      "\n스토어 검사 연결: npx mimi-seed init\n"
      + `CI에서 반복 검사: ${command}\n`
      + "  (이 프로젝트의 package.json에 devEngines가 있어, 프로젝트 안에서 그냥 실행한 npx는 EBADDEVENGINES로 멈출 수 있습니다)\n",
    appsFailed: (msg: string) => `앱 목록 조회 실패: ${msg}\n`,
    noApps: "등록된 앱이 없습니다. `mimi-seed init` 후 앱을 등록하세요.\n",
    app: (name: string) => `앱: ${name}\n\n`,
    appsParseFailed: (raw: string) => `앱 목록 파싱 실패: ${raw}\n`,
    scoring: "📊 Readiness 점수 계산 중...\n",
    scoreFailed: (msg: string) => `점수 조회 실패: ${msg}\n`,
    score: (bar: string) => `\n점수: ${bar}\n\n`,
    byModule: "── 모듈별 ──\n",
    blockers: "🚫 블로커:\n",
    warnings: "⚠ 경고:\n",
    stepIntegration: (url: string) => `연결 진단    ${url}`,
    stepCopy: (url: string) => `문구 보강    mimi-seed notes  또는  ${url}`,
    stepScreenshot: (url: string) => `스크린샷     ${url}`,
    stepChecklist: (url: string) => `체크리스트   ${url}`,
    nextSteps: "→ 다음 단계:\n",
    preview: "  미리보기: mimi-seed deploy --dry-run\n\n",
    ready: "✓ 출시 준비 완료!\n",
    notReady: (score: number) => `아직 ${score}/100 — 위 다음 단계를 진행하세요.\n`,
    rangeTitle: "공지 초안 범위 (mimi-seed notes 기준):",
    rangeFromTag: (tag: string, from: string, head: string, count: number | null) =>
      `  ${tag} (${from}) → HEAD (${head})${count === null ? "" : `, 커밋 ${count}개`}`,
    rangeOverLimit: (limit: number, count: number, canRaise: boolean) =>
      `  ! notes 는 기본으로 최근 ${limit}개만 씁니다. ${canRaise ? `${count}개 모두 쓰려면 --limit ${count}, 아니면 ` : ""}--from 으로 범위를 좁히세요.`,
    rangeNoTag: (head: string, limit: number) =>
      `  태그가 없어 HEAD (${head}) 기준 최근 커밋을 최대 ${limit}개까지 씁니다. 지난 출시 지점이 있으면 --from 으로 정하세요.`,
    rangeDirty:
      "  ! 이 폴더에 커밋되지 않은 변경이 있습니다. 위 점검은 이 변경까지 봤지만 공지 초안은 커밋만 봅니다 — 같은 후보를 보려면 먼저 커밋하세요.",
    rangeNext: "  초안 만들기: mimi-seed notes",
    rangeNextAt: (dir: string) => `  초안 만들기: 점검한 폴더(${dir})에서 mimi-seed notes`,
  },
  {
    noAccount: "For remote commands, set MIMI_SEED_WEB_BASE to your team console and run `mimi-seed init`.\n",
    missingOptionValue: (option: string) => `Provide a value after ${option}.`,
    unknownOption: (option: string) => `Unknown check option: ${option}`,
    unexpectedArgument: (value: string) => `Unexpected check argument: ${value}`,
    localAppConflict: "--app is remote-only and cannot be combined with --local, --path, or --json.\n",
    localFailed: (message: string) => `Release Doctor failed: ${message}\n`,
    title: "mimi-seed check — pre-launch check\n\n",
    localNext: "\nConnect store checks: npx mimi-seed init\nRun in CI: npx mimi-seed check --local --fail-on-blocker\n",
    localNextDevEngines: (command: string) =>
      "\nConnect store checks: npx mimi-seed init\n"
      + `Run in CI: ${command}\n`
      + "  (this project's package.json declares devEngines, so a plain npx run inside it can stop with EBADDEVENGINES)\n",
    appsFailed: (msg: string) => `Failed to list apps: ${msg}\n`,
    noApps: "No apps registered. Run `mimi-seed init`, then register an app.\n",
    app: (name: string) => `App: ${name}\n\n`,
    appsParseFailed: (raw: string) => `Failed to parse the app list: ${raw}\n`,
    scoring: "📊 Computing the readiness score...\n",
    scoreFailed: (msg: string) => `Failed to fetch the score: ${msg}\n`,
    score: (bar: string) => `\nScore: ${bar}\n\n`,
    byModule: "── By module ──\n",
    blockers: "🚫 Blockers:\n",
    warnings: "⚠ Warnings:\n",
    stepIntegration: (url: string) => `Connections   ${url}`,
    stepCopy: (url: string) => `Copy          mimi-seed notes  or  ${url}`,
    stepScreenshot: (url: string) => `Screenshots   ${url}`,
    stepChecklist: (url: string) => `Checklist     ${url}`,
    nextSteps: "→ Next steps:\n",
    preview: "  Preview: mimi-seed deploy --dry-run\n\n",
    ready: "✓ Ready to launch!\n",
    notReady: (score: number) => `Still ${score}/100 — work through the next steps above.\n`,
    rangeTitle: "Release-notes range (what mimi-seed notes would use):",
    rangeFromTag: (tag: string, from: string, head: string, count: number | null) =>
      `  ${tag} (${from}) → HEAD (${head})${count === null ? "" : `, ${count} commit(s)`}`,
    rangeOverLimit: (limit: number, count: number, canRaise: boolean) =>
      `  ! notes uses only the latest ${limit} by default. ${canRaise ? `To use all ${count}: --limit ${count}, or n` : "N"}arrow the range with --from.`,
    rangeNoTag: (head: string, limit: number) =>
      `  No tag yet, so at most the latest ${limit} commits ending at HEAD (${head}) are used. Set the last release point with --from.`,
    rangeDirty:
      "  ! This folder has uncommitted changes. The check above saw them, but release notes only see commits — commit first so both look at the same candidate.",
    rangeNext: "  Draft them: mimi-seed notes",
    rangeNextAt: (dir: string) => `  Draft them: run mimi-seed notes in the checked folder (${dir})`,
  },
);

/**
 * npm enforces a project's `devEngines` on every `npx` run inside it (EBADDEVENGINES before the CLI starts), so the
 * CI command we suggest must use a throwaway prefix there.
 */
function declaresDevEngines(projectPath: string): boolean {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(projectPath, "package.json"), "utf8")) as { devEngines?: unknown };
    return Boolean(manifest.devEngines) && typeof manifest.devEngines === "object";
  } catch {
    // devEngines 를 확인할 수 없으면 일반 npx 명령을 제안한다 — package.json 이 깨졌다면 npm 이 먼저 EJSONPARSE 로 알린다
    return false;
  }
}

/** The `check` command with a throwaway npm prefix, in the shell the platform uses (PowerShell on Windows). */
export function devEnginesCheckCommand(platform: NodeJS.Platform): string {
  return platform === "win32"
    ? "$p = New-Item -ItemType Directory (Join-Path $env:TEMP ([guid]::NewGuid())); "
      + "npx -y --prefix $p.FullName mimi-seed check --local --path . --fail-on-blocker"
    : "npx -y --prefix \"$(mktemp -d)\" mimi-seed check --local --path . --fail-on-blocker";
}

/**
 * 같은 출시 후보를 보도록 `notes` 가 쓸 커밋 범위를 점검 결과 옆에 보여준다. 점검은 작업 트리를 보고 노트는
 * 커밋을 보므로, 커밋되지 않은 변경이 있으면 둘이 다른 대상을 본다는 것도 함께 알린다. git 저장소가 아니면 비운다.
 */
/** 같은 폴더인가 — 심볼릭 링크와 Windows 드라이브 · 대소문자 차이를 맞춘 뒤 비교한다. */
function sameFolder(a: string, b: string): boolean {
  const norm = (p: string) => {
    let real = path.resolve(p);
    try { real = fs.realpathSync.native(real); } catch { /* 없는 경로면 resolve 결과로 비교한다 */ }
    return process.platform === "win32" ? real.toLowerCase() : real;
  };
  return norm(a) === norm(b);
}

export function renderNotesRange(projectPath: string, cwd: string = process.cwd()): string {
  if (!isGitRepo(projectPath)) return "";
  const head = resolveCommit(projectPath, "HEAD");
  if (!head) return "";
  const m = M();
  const tag = getLatestTag(projectPath);
  const lines = [m.rangeTitle];
  if (tag) {
    const from = resolveCommit(projectPath, `refs/tags/${tag}`);
    const count = countCommits(projectPath, { from: `refs/tags/${tag}`, to: "HEAD" });
    lines.push(m.rangeFromTag(tag, from ?? "?", head, count));
    // notes 는 기본으로 최근 DEFAULT_NOTES_LIMIT 개만 쓴다 — 범위가 더 길면 그 사실을 여기서 먼저 알린다.
    if (count !== null && count > DEFAULT_NOTES_LIMIT) lines.push(m.rangeOverLimit(DEFAULT_NOTES_LIMIT, count, count <= MAX_NOTES_LIMIT));
  } else {
    lines.push(m.rangeNoTag(head, DEFAULT_NOTES_LIMIT));
  }
  // 점검은 projectPath 아래만 봤다 — 모노레포 옆 패키지의 변경으로 "점검이 본 변경"이라고 말하지 않게 범위를 맞춘다.
  if (hasUncommittedChanges(projectPath, { here: true })) lines.push(m.rangeDirty);
  // notes 에는 --path 가 없어 현재 폴더의 저장소를 쓴다. 다른 폴더를 점검했다면 그 폴더에서 실행하라고 안내한다.
  lines.push(sameFolder(projectPath, cwd) ? m.rangeNext : m.rangeNextAt(projectPath));
  return `\n${lines.join("\n")}\n`;
}

export interface CheckArgs {
  appId?: string;
  projectPath: string;
  projectPathExplicit: boolean;
  failOnBlocker: boolean;
  local: boolean;
  json: boolean;
}

export function parseCheckArgs(argv: string[]): CheckArgs {
  const args: CheckArgs = {
    projectPath: process.cwd(),
    projectPathExplicit: false,
    failOnBlocker: false,
    local: false,
    json: false,
  };
  const takeValue = (option: string, index: number): string => {
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(M().missingOptionValue(option));
    return value;
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--app") args.appId = takeValue(token, i++);
    else if (token === "--path") {
      args.projectPath = takeValue(token, i++);
      args.projectPathExplicit = true;
    } else if (token === "--fail-on-blocker") args.failOnBlocker = true;
    else if (token === "--local") args.local = true;
    else if (token === "--json") args.json = true;
    else if (token.startsWith("-")) throw new Error(M().unknownOption(token));
    else throw new Error(M().unexpectedArgument(token));
  }
  return args;
}

function renderScore(score: number): string {
  const filled = Math.round(score / 5);
  const bar = "█".repeat(filled) + "░".repeat(20 - filled);
  const color = score >= 80 ? kleur.green : score >= 50 ? kleur.yellow : kleur.red;
  return color(`${bar} ${score}/100`);
}

const MODULE_LABELS: Record<string, string> = {
  integration: "Integration",
  copy:        "Copy Studio",
  screenshot:  "Screenshot",
  checklist:   "Checklist",
};

export async function cmdCheck(argv: string[]): Promise<void> {
  let args: CheckArgs;
  try {
    args = parseCheckArgs(argv);
  } catch (error) {
    process.stderr.write(kleur.red(`${error instanceof Error ? error.message : String(error)}\n`));
    process.exitCode = 2;
    return;
  }
  const cfg = await getEffectiveConfig();

  // The free acquisition path must produce value before asking for credentials. Existing connected
  // users retain the richer remote readiness score; --local always forces repository-only checks.
  const localRequested = args.local || args.json || args.projectPathExplicit;
  if (args.appId && localRequested) {
    process.stderr.write(kleur.red(M().localAppConflict));
    process.exitCode = 2;
    return;
  }
  if (args.appId && !cfg) {
    process.stderr.write(kleur.red(M().noAccount));
    process.exitCode = 1;
    return;
  }
  if (localRequested || !cfg) {
    const finish = usageRun("check", args.projectPath);
    try {
      const report = await scanReleaseDoctor(args.projectPath);
      process.stdout.write(args.json
        ? `${JSON.stringify(report, null, 2)}\n`
        : renderReleaseDoctor(report, resolveLang()));
      if (!args.json && !process.env.CI) {
        process.stdout.write(renderNotesRange(args.projectPath));
        process.stdout.write((declaresDevEngines(args.projectPath)
          ? M().localNextDevEngines(devEnginesCheckCommand(process.platform))
          : M().localNext) + telemetryNotice());
      }
      if (args.failOnBlocker && report.counts.blocker > 0) process.exitCode = 1;
      await finish("completed", report);
    } catch (error) {
      process.stderr.write(kleur.red(M().localFailed(error instanceof Error ? error.message : String(error))));
      process.exitCode = 2;
      await finish("failed");
    }
    return;
  }

  const remoteDone = cliActivity("remote-check");
  process.stdout.write(kleur.bold(M().title));

  const appsResult = await mcpCall(cfg.endpoint, cfg.token, "list_apps", {});
  if (appsResult.isError) {
    process.stdout.write(kleur.red(M().appsFailed(appsResult.text)));
    process.exit(1);
  }

  let appId = args.appId;
  if (!appId) {
    try {
      const apps = JSON.parse(appsResult.text);
      if (!Array.isArray(apps) || apps.length === 0) {
        process.stdout.write(kleur.yellow(M().noApps));
        process.exit(0);
      }
      appId = apps[0].id as string;
      process.stdout.write(kleur.dim(M().app(apps[0].name ?? appId)));
    } catch {
      process.stdout.write(kleur.red(M().appsParseFailed(appsResult.text.slice(0, 80))));
      process.exit(1);
    }
  }

  process.stdout.write(M().scoring);
  const readinessResult = await mcpCall(cfg.endpoint, cfg.token, "get_readiness", { app_id: appId });

  if (readinessResult.isError) {
    process.stdout.write(kleur.red(M().scoreFailed(readinessResult.text)));
    process.exit(1);
  }

  let hasBlocker = false;
  try {
    const data = JSON.parse(readinessResult.text) as {
      score?: number;
      modules?: Record<string, number>;
      blockers?: string[];
      warnings?: string[];
    };
    const score = data.score ?? 0;
    process.stdout.write(M().score(renderScore(score)));

    if (data.modules) {
      process.stdout.write(kleur.dim(M().byModule));
      for (const [key, val] of Object.entries(data.modules)) {
        const label = MODULE_LABELS[key] ?? key;
        const color = val >= 25 ? kleur.green : val >= 10 ? kleur.yellow : kleur.red;
        process.stdout.write(`  ${label.padEnd(12)} ${color(String(val).padStart(2))}/25\n`);
      }
      process.stdout.write("\n");
    }

    if (data.blockers?.length) {
      hasBlocker = true;
      process.stdout.write(kleur.bold(M().blockers));
      for (const b of data.blockers) process.stdout.write(`  ${kleur.red("•")} ${b}\n`);
      process.stdout.write("\n");
    }

    if (data.warnings?.length) {
      process.stdout.write(kleur.bold(M().warnings));
      for (const w of data.warnings) process.stdout.write(`  ${kleur.yellow("•")} ${w}\n`);
      process.stdout.write("\n");
    }

    // 모듈 약점 → 구체적 다음 액션 (doctor 처럼 막다른 길이 아니라 명령/링크 제시)
    const base = `${cfg.webBase}/apps/${appId}`;
    const nextSteps: string[] = [];
    if (data.modules) {
      if ((data.modules.integration ?? 25) < 25) nextSteps.push(M().stepIntegration(`${base}/integration`));
      if ((data.modules.copy ?? 25) < 25) nextSteps.push(M().stepCopy(`${base}/copy`));
      if ((data.modules.screenshot ?? 25) < 25) nextSteps.push(M().stepScreenshot(`${base}/screenshots`));
      if ((data.modules.checklist ?? 25) < 25) nextSteps.push(M().stepChecklist(`${base}/launch`));
    }
    if (nextSteps.length) {
      process.stdout.write(kleur.bold(M().nextSteps));
      for (const s of nextSteps) process.stdout.write(`  ${kleur.cyan("•")} ${s}\n`);
      process.stdout.write(kleur.dim(M().preview));
    }

    if (!hasBlocker) {
      process.stdout.write(score >= 80 ? kleur.green(M().ready) : kleur.yellow(M().notReady(score)));
    }
  } catch {
    for (const line of readinessResult.text.split("\n")) process.stdout.write("  " + line + "\n");
  }

  await remoteDone?.();
  if (hasBlocker && args.failOnBlocker) process.exit(1);
}
