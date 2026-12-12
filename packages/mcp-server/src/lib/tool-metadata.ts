import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import type { ToolManifest } from './package-root.js';

export type ToolKind = 'read' | 'write' | 'destructive';

export interface ToolMeta {
  name: string;
  domain: string;
  kind: ToolKind;
  /** 외부 서비스를 호출하지 않음 (openWorldHint: false). */
  local: boolean;
  idempotent: boolean;
  /**
   * destructive 도구가 자기 confirm 류 파라미터로 **모든 파괴적 경로**를 스스로 막는다 (manifest `ownGate`).
   * 레지스트라는 이런 도구에만 가드 주입을 생략한다 — 선언 없이 confirm 파라미터만 있으면 throw.
   */
  ownGate: boolean;
  /** 확인 플래그와 무관하게 매 호출 사용자 승인을 받는다 (manifest `approval`). */
  approval: boolean;
  /** 이 이름이 폐기 예정 별칭이면 정식 도구 이름. */
  deprecatedFor?: string;
  /** 이 도구를 가리키는 폐기 예정 별칭들. */
  aliases: string[];
}

export function buildToolIndex(manifest: ToolManifest): Map<string, ToolMeta> {
  const index = new Map<string, ToolMeta>();
  const aliasesOf = new Map<string, string[]>();
  for (const [oldName, newName] of Object.entries(manifest.deprecated ?? {})) {
    aliasesOf.set(newName, [...(aliasesOf.get(newName) ?? []), oldName]);
  }
  for (const [domain, entry] of Object.entries(manifest.domains)) {
    const write = new Set(entry.write ?? []);
    const destructive = new Set(entry.destructive ?? []);
    const local = new Set(entry.local ?? []);
    const idempotent = new Set(entry.idempotent ?? []);
    const ownGate = new Set(entry.ownGate ?? []);
    const approval = new Set(entry.approval ?? []);
    for (const name of entry.tools) {
      const kind: ToolKind = destructive.has(name) ? 'destructive' : write.has(name) ? 'write' : 'read';
      index.set(name, {
        name,
        domain,
        kind,
        local: local.has(name),
        idempotent: kind === 'read' || idempotent.has(name),
        ownGate: ownGate.has(name),
        approval: approval.has(name),
        deprecatedFor: manifest.deprecated?.[name],
        aliases: aliasesOf.get(name) ?? [],
      });
    }
  }
  return index;
}

// ── title ──────────────────────────────────────────────────────────────────

const BRAND_PREFIXES: Array<[string, string]> = [
  ['tiktok_business_', 'TikTok Business'],
  ['mimi_seed_', 'Mimi Seed'],
  ['playstore_', 'Play Store'],
  ['appstore_', 'App Store'],
  ['firebase_', 'Firebase'],
  ['admob_', 'AdMob'],
  ['iam_', 'Cloud IAM'],
  ['gcp_', 'GCP'],
  ['bigquery_', 'BigQuery'],
  ['ga4_', 'GA4'],
  ['gsc_', 'Search Console'],
  ['naver_', 'Naver'],
  ['googleads_', 'Google Ads'],
  ['facebook_', 'Facebook'],
  ['instagram_', 'Instagram'],
  ['threads_', 'Threads'],
  ['youtube_', 'YouTube'],
  ['video_', 'Video'],
  ['jenkins_', 'Jenkins'],
  ['ci_', 'CI'],
  ['android_', 'Android'],
];

const WORD_CASE: Record<string, string> = {
  iap: 'IAP', ios: 'iOS', sa: 'SA', url: 'URL', uac: 'UAC', ai: 'AI', iam: 'IAM', ga4: 'GA4', indexnow: 'IndexNow',
  playstore: 'Play Store', appstore: 'App Store', bigquery: 'BigQuery', youtube: 'YouTube',
};

/** `playstore_submit_release` → `Play Store: Submit release`. */
export function toolTitle(name: string): string {
  const brand = BRAND_PREFIXES.find(([prefix]) => name.startsWith(prefix));
  const rest = brand ? name.slice(brand[0].length) : name;
  const words = rest.split('_').filter(Boolean).map((w) => WORD_CASE[w] ?? w);
  const sentence = words.join(' ');
  const capitalized = sentence.charAt(0).toUpperCase() + sentence.slice(1);
  return brand ? `${brand[1]}: ${capitalized}` : capitalized;
}

/**
 * MCP 명세의 기본값(readOnlyHint=false · idempotentHint=false · openWorldHint=true)과 같은 힌트는 싣지 않는다 —
 * 도구 목록은 연결마다 에이전트 컨텍스트에 실리고, 생략과 기본값은 명세상 같은 뜻이다. destructiveHint 는 예외로
 * 항상 싣는다: 기본값이 true 라, 생략하면 명세를 느슨하게 읽는 클라이언트가 읽기 도구에도 "파괴" 경고를 붙일 수 있다.
 */
export function annotationsFor(meta: ToolMeta): ToolAnnotations & { title: string } {
  const title = meta.deprecatedFor ? `${toolTitle(meta.name)} (deprecated)` : toolTitle(meta.name);
  return {
    title,
    ...(meta.kind === 'read' ? { readOnlyHint: true } : {}),
    destructiveHint: meta.kind === 'destructive',
    ...(meta.idempotent ? { idempotentHint: true } : {}),
    ...(meta.local ? { openWorldHint: false } : {}),
  };
}

/** 생략된 힌트를 명세 기본값으로 채운 실효값 — 테스트·카탈로그가 "이 도구는 읽기 전용인가"를 물을 때 쓴다. */
export function effectiveHints(annotations: ToolAnnotations | undefined): Required<Omit<ToolAnnotations, 'title'>> {
  return {
    readOnlyHint: annotations?.readOnlyHint ?? false,
    destructiveHint: annotations?.destructiveHint ?? true,
    idempotentHint: annotations?.idempotentHint ?? false,
    openWorldHint: annotations?.openWorldHint ?? true,
  };
}
