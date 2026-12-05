import { beginActivity, collectorBase, consentPath, isUsageCI, PUBLIC_COLLECTOR, readConsent, type Consent } from "#core/usage.js";
import fs from "node:fs";
import path from "node:path";
import { createHmac, randomUUID } from "node:crypto";
import { catalog } from "./i18n.js";
import { fetchWithTimeout } from "./lib/http.js";
import { writeCredentialJson } from "#core/atomic-write.js";
import type { ReleaseDoctorReport } from "#core/checks/release-doctor.js";
import { version } from "../package.json";

const M = catalog(
  {
    notice: "선택 사항 · CLI와 MCP 사용량 측정에 참여하려면 mimi-seed telemetry --help를 확인하세요.\n",
    ask: (url: string) => `CLI와 MCP 사용 빈도 및 재사용률 측정에 참여할까요? ${url}에 임의 설치 ID, 실행 종류와 CI 여부를 보냅니다. check·setup은 프로젝트 해시와 진단 정보도 보냅니다. 도구 인자와 응답은 제외합니다. 끄기: mimi-seed telemetry off\nhttps://mimi-seed.oddbout.com/privacy/sdk-usage/ [y/N] `,
    legacy: "기존 check·setup 측정만 켜져 있습니다. CLI와 MCP로 확대하려면 mimi-seed telemetry on을 실행하세요.\n",
    enabled: (destination: string) => `CLI와 MCP 사용량 측정 켜짐. ${destination}에 가명 설치 ID·프로젝트 해시·실행 결과를 전송합니다. 끄기: mimi-seed telemetry off\n`,
    disabled: "사용량 측정 꺼짐. MIMI_SEED_TELEMETRY=0으로도 끌 수 있습니다.\n",
    invalid: "사용법: mimi-seed telemetry on|off|status\n",
    invalidCollector: "MIMI_SEED_WEB_BASE에 유효한 HTTPS 수집 주소를 지정하거나 환경변수를 해제하세요. 설정은 변경되지 않았습니다.\n",
  },
  {
    notice: "Optional CLI and MCP measurement: see mimi-seed telemetry --help to participate.\n",
    ask: (url: string) => `Share CLI and MCP activity to measure repeat use? ${url} receives a random installation ID, activity category and CI flag. Check and setup also send a project hash and diagnostics. Tool arguments and responses are excluded. Disable with mimi-seed telemetry off.\nhttps://mimi-seed.oddbout.com/privacy/sdk-usage/ [y/N] `,
    legacy: "Only check/setup measurement is enabled. Run mimi-seed telemetry on to include CLI and MCP activity.\n",
    enabled: (destination: string) => `CLI and MCP usage measurement enabled. Pseudonymous installation IDs, project hashes and run results go to ${destination}. Disable: mimi-seed telemetry off\n`,
    disabled: "Usage measurement disabled. MIMI_SEED_TELEMETRY=0 also disables it.\n",
    invalid: "Usage: mimi-seed telemetry on|off|status\n",
    invalidCollector: "Set MIMI_SEED_WEB_BASE to a valid HTTPS collector address or unset it. Settings were unchanged.\n",
  },
);

// installationId + salt 는 프로젝트 해시를 역산하는 열쇠라 자격증명처럼 0600 으로 쓴다.
function writeConsent(value: Consent): void {
  writeCredentialJson(consentPath(), value);
}
export function telemetryEnabled(): boolean {
  const webBase = collectorBase();
  if (!webBase) return false;
  const override = process.env.MIMI_SEED_TELEMETRY;
  if (override !== undefined && override !== '1') return false;
  // An old environment override must not start sending to the new public collector.
  if (override === '1' && webBase !== PUBLIC_COLLECTOR) {
    // A saved opt-out also takes precedence over a persistent team environment override.
    try {
      const saved = JSON.parse(fs.readFileSync(consentPath(), "utf8")) as Consent;
      return saved.enabled === true;
    } catch { return !fs.existsSync(consentPath()); }
  }
  return readConsent(webBase).enabled === true;
}
function canOffer(): boolean {
  return !!collectorBase() && process.env.MIMI_SEED_TELEMETRY === undefined && !isUsageCI(process.env)
    && !fs.existsSync(consentPath());
}

export function telemetryNotice(): string {
  return canOffer() && (process.stdout.isTTY || process.env.MIMI_SEED_WEB_BASE) ? M().notice : "";
}

export async function offerTelemetry(ask: (question: string) => Promise<string>): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY || !canOffer()) return;
  const base = collectorBase();
  if (!base) return;
  const answer = await ask(M().ask(base));
  if (canOffer() && collectorBase() === base) {
    try { cmdTelemetry([/^(y|yes)$/i.test(answer.trim()) ? "on" : "off"]); }
    catch { /* Read-only home: leave setup usable without enabling collection. */ process.stderr.write(M().disabled); }
  }
}

export function cliActivity(command: string | undefined) {
  switch (command) {
    case "init": case "doctor": case "notes": case "review": case "deploy": case "remote-check":
      return beginActivity(command, process.env, fetchWithTimeout);
  }
}

export function cmdTelemetry(argv: string[]): void {
  const action = argv[0] ?? "status";
  if (argv.length > 1 || !["on", "off", "status"].includes(action)) {
    process.stderr.write(M().invalid); process.exitCode = 2; return;
  }
  const webBase = collectorBase();
  if (action === "on" && !webBase) {
    process.stderr.write(M().invalidCollector); process.exitCode = 1; return;
  }
  if (action === "on" && webBase) {
    const consent = readConsent(webBase);
    writeConsent({ webBase, enabled: true, scope: "sdk", installationId: consent.enabled ? consent.installationId : randomUUID(), salt: consent.enabled ? consent.salt : randomUUID() });
  }
  if (action === "off") writeConsent({ enabled: false });
  const current = webBase && readConsent(webBase);
  process.stdout.write(!webBase || !telemetryEnabled() ? M().disabled
    : current && current.enabled && current.scope === "sdk" ? M().enabled(webBase) : M().legacy);
}

export type UsageOutcome = "completed" | "failed" | "incomplete";
function frameworkAt(root: string): string {
  if (fs.existsSync(path.join(root, "ProjectSettings", "ProjectSettings.asset"))) return "unity";
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (deps.expo) return "expo";
    if (deps["react-native"]) return "react-native";
  } catch { /* Only a category leaves this function. */ }
  return "native-or-unknown";
}
export function usageRun(command: "check" | "setup", projectPath: string):
  (outcome: UsageOutcome, report?: ReleaseDoctorReport) => Promise<void> {
  const baseUrl = collectorBase();
  if (!baseUrl || !telemetryEnabled()) return async () => {};
  try {
    const consent = readConsent(baseUrl);
    // A team-only environment override is ephemeral. It must never persist or resurrect a revoked ID.
    const installationId = consent.enabled ? consent.installationId : randomUUID();
    const salt = consent.enabled ? consent.salt : randomUUID();
    let normalized = path.resolve(projectPath);
    try { normalized = fs.realpathSync(normalized); } catch { /* A failed check can still be measured. */ }
    if (process.platform === "win32") normalized = normalized.toLowerCase();
    const base = {
      schema: 1, installationId,
      projectId: createHmac("sha256", salt).update(normalized).digest("hex"),
      runId: randomUUID(), version, os: process.platform,
      ci: isUsageCI(process.env), command,
      framework: frameworkAt(normalized),
    };
    const started = Date.now();
    return async (outcome, report) => {
      if (!telemetryEnabled() || collectorBase() !== baseUrl) return;
      const current = readConsent(baseUrl);
      if (consent.enabled && (!current.enabled || current.installationId !== installationId)) return;
      // Explicit allowlist projection: never spread a report, credential, error, or path into a payload.
      const payload = {
        ...base, outcome, durationMs: Math.min(86_400_000, Math.max(0, Date.now() - started)),
        platforms: report?.platforms ?? [],
        codes: [...new Set(report?.findings.map(f => f.code).filter(c => /^[a-zA-Z0-9_]{1,80}$/.test(c)) ?? [])].slice(0, 60),
      };
      try {
        await fetchWithTimeout(`${baseUrl}/api/sdk-usage`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify(payload), redirect: "error",
        }, 800);
      } catch { /* Measurement must never change the command's result or delay it indefinitely. */ }
    };
  } catch { return async () => {}; }
}
