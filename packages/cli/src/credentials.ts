// 자격증명 레지스트리 — `doctor` · `auth status --all` · `setup` 이 **공유하는 단일 SSOT**.

import os from "node:os";
import { resolveLang, type Lang } from "#core/lang.js";
import { t } from "./i18n.js";
import * as detect from "./credential-detection.js";
import { CORE_CREDENTIALS } from "./credential-core.js";
import { CI_CREDENTIALS } from "./credential-ci.js";
import { MARKETING_CREDENTIALS } from "./credential-marketing.js";
import { buildSetupPlan, findMissingRequired, type PlanOpts } from "./credential-plan.js";
import type { CredId, CredSpec, Detected, Platform } from "./credential-types.js";

export type {
  CredGroup, CredId, CredSpec, Detected, LocalizedLines, LocalizedText, Platform, Requirement, SetupKind,
} from "./credential-types.js";
export { isSatisfied, type PlanOpts } from "./credential-plan.js";

export const CREDENTIALS: readonly CredSpec[] = [
  ...CORE_CREDENTIALS,
  ...CI_CREDENTIALS,
  ...MARKETING_CREDENTIALS,
];

/**
 * 별도 소셜 MCP 서버(mimi-seed-social-mcp)의 도구가 쓰는 자격증명. 이걸 연결한 사용자에게는 그 서버 등록법을
 * 알려야 한다 — 메인 서버만 등록돼 있으면 연결해 놓고도 게시 도구가 안 보인다. (YouTube 업로드는 메인 서버.)
 */
export const SOCIAL_SERVER_CREDENTIALS = ["facebook", "instagram", "threads", "tiktok"] as const satisfies readonly CredId[];

export function isSocialServerCredential(id: CredId): boolean {
  return (SOCIAL_SERVER_CREDENTIALS as readonly CredId[]).includes(id);
}

/** 소셜 서버 자격증명이 하나라도 저장돼 있나 — 연결이 일부만 성공해도 그 도구는 소셜 서버에서 쓴다. */
export function hasSocialServerCredential(detected: Map<CredId, Detected>): boolean {
  return SOCIAL_SERVER_CREDENTIALS.some((id) => detected.get(id)?.present);
}

// ── 지역화 접근자 — 렌더 시점에 언어를 고른다 (모듈 로드 시점이 아니다). ──

export function credLabel(spec: CredSpec, lang: Lang = resolveLang()): string {
  return spec.label[lang];
}

export function credNote(spec: CredSpec, lang: Lang = resolveLang()): string | undefined {
  return spec.note?.[lang];
}

export function credObtain(spec: CredSpec, lang: Lang = resolveLang()): string[] {
  return spec.obtain[lang];
}

export function credById(id: CredId): CredSpec {
  const spec = tryCredById(id);
  if (!spec) throw new Error(t().common.unknownCredential(id));
  return spec;
}

/** 손으로 쓴 `.mimi-seed.json` 처럼 신뢰할 수 없는 입력에서 id 가 올 때 쓴다 (throw 하지 않음). */
export function tryCredById(id: string): CredSpec | undefined {
  return CREDENTIALS.find((c) => c.id === id);
}

export function detectAll(
  home: string = os.homedir(),
  startDir: string = process.cwd(),
): Map<CredId, Detected> {
  return new Map(CREDENTIALS.map((c) => [c.id, detect.withFileCheck(c, home, startDir)]));
}

/**
 * `~/.mimi-seed/<file>` 이 있는데 읽거나 파싱할 수 없으면 "손상: 경로 · 원인 → 복구 명령" 문구, 아니면 null.
 * doctor 계정 섹션 · deploy 처럼 탐지 표 밖에서 그 파일을 "없음"으로 안내하기 직전에 부른다. 복구 명령은 그 파일을
 * 가진 자격증명 명세의 fix 를 쓴다 — 탐지 표(Detected.invalid)와 같은 안내가 나오게.
 */
export function credentialFileProblemMessage(displayFile: string, home: string = os.homedir()): string | null {
  const invalid = detect.fileProblem(displayFile, home);
  if (!invalid) return null;
  const fix = CREDENTIALS.find((spec) => spec.file === displayFile)?.fix ?? "mimi-seed setup";
  return credentialProblemText(invalid, fix);
}

/** Detected.invalid 를 사용자 문구로 — 잠김(암호화·키 없음)은 "손상"이라 부르지 않는다. 복구는 둘 다 다시 연결. */
export function credentialProblemText(invalid: NonNullable<Detected["invalid"]>, fix: string): string {
  const m = t().doctor;
  return invalid.locked ? m.credLocked(invalid.file, invalid.reason, fix) : m.credCorrupt(invalid.file, invalid.reason, fix);
}

export function missingRequired(detected: Map<CredId, Detected>, platforms: Platform[]): CredSpec[] {
  return findMissingRequired(CREDENTIALS, detected, platforms);
}

export function planSetup(detected: Map<CredId, Detected>, opts: PlanOpts = {}): CredSpec[] {
  return buildSetupPlan(CREDENTIALS, detected, opts);
}
