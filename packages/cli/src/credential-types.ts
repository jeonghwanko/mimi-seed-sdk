import type { Lang } from "#core/lang.js";
import type { McpBin } from "./mcp-bin.js";

/** 사람이 읽는 텍스트는 언어별로 들고 있는다 — 렌더 시점에 resolveLang() 으로 고른다. */
export type LocalizedText = Record<Lang, string>;
export type LocalizedLines = Record<Lang, string[]>;

export type CredId =
  | "mimiseed"
  | "oauth"
  | "appstore"
  | "playstore"
  | "onestore"
  | "bigquery"
  | "drive"
  | "jenkins"
  | "github"
  | "gitlab"
  | "googleads"
  | "youtube"
  | "facebook"
  | "instagram"
  | "threads"
  | "tiktok"
  | "anthropic";

/**
 * required — 항상 필요.
 * platform — 그 플랫폼을 배포할 때만 필요 (예: iOS 프로젝트에서의 App Store Connect).
 * optional — 없어도 대부분 동작.
 */
export type Requirement = "required" | "platform" | "optional";

export type CredGroup = "core" | "ci" | "marketing";
export type Platform = "android" | "ios";

export type SetupKind =
  | { kind: "mcp-bin"; bin: McpBin; args?: string[] }
  | { kind: "cli"; handler: "github" | "gitlab" }
  | { kind: "command"; run: string }
  | { kind: "env"; envVar: string };

export interface Detected {
  present: boolean;
  detail?: string;
  /** 매니페스트가 특정 자격증명 identity를 요구할 때 비교할 비밀이 아닌 식별자. */
  identity?: Record<string, string>;
  /** 파일은 있지만 곧 재연결이 필요한 시간 기반 자격증명 상태. */
  freshness?: "fresh" | "expiring" | "expired";
  /** 상태표 표시용 남은 일수. expired 면 0. */
  daysRemaining?: number;
  /** 손상·권한 오류와 키가 없는 잠김(`locked`)을 파일 없음과 구분한다. reason 에는 파일 내용을 싣지 않는다. */
  invalid?: { file: string; reason: string; locked?: boolean };
}

export interface CredSpec {
  id: CredId;
  label: LocalizedText;
  requirement: Requirement;
  platform?: Platform;
  group: CredGroup;
  /** 표시용 경로 (~ 표기). */
  file?: string;
  /** 이 자격증명이 없어도, 이 중 하나가 있으면 "동작은 한다"는 뜻. */
  fallbackOn?: CredId[];
  /** doctor / status 가 보여줄 복구 명령. 명령어라 번역하지 않는다. */
  fix: string;
  setup: SetupKind;
  /** "이거 어떻게 구해요?" — 벤더 콘솔에서 미리 발급받아 와야 하는 것들. */
  obtain: LocalizedLines;
  /** docs/credentials.md 의 앵커 (마법사가 딥링크한다). */
  docsAnchor?: string;
  note?: LocalizedText;
  detect(home: string, startDir?: string): Detected;
}

export type CredentialSpecs<G extends CredGroup> = readonly (CredSpec & { group: G })[];
