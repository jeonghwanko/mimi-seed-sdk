import { consoleBase } from "#core/console-url.js";
import type { CredGroup, CredId, CredSpec, Detected, Platform, Requirement } from "./credential-types.js";

/** fallback 을 감안한 "동작하는가" 판정 — 예: Play SA 가 없어도 OAuth 가 있으면 동작한다. */
export function isSatisfied(spec: CredSpec, detected: Map<CredId, Detected>): boolean {
  if (detected.get(spec.id)?.present) return true;
  return (spec.fallbackOn ?? []).some((f) => detected.get(f)?.present);
}

/** 이 프로젝트에서 **빠져 있으면 안 되는** 것들. */
export function findMissingRequired(
  specs: readonly CredSpec[],
  detected: Map<CredId, Detected>,
  platforms: Platform[],
): CredSpec[] {
  return specs.filter((spec) => {
    if (spec.id === "mimiseed") return !!consoleBase(process.env.MIMI_SEED_WEB_BASE) && !isSatisfied(spec, detected);
    if (spec.requirement === "optional") return false;
    if (spec.requirement === "platform" && !platforms.includes(spec.platform!)) return false;
    return !isSatisfied(spec, detected);
  });
}

const GROUP_ORDER: Record<CredGroup, number> = { core: 0, ci: 1, marketing: 2 };
const REQ_ORDER: Record<Requirement, number> = { required: 0, platform: 1, optional: 2 };

export interface PlanOpts {
  /** 이 id 들만 다룬다. */
  only?: CredId[];
  /** 이미 연결돼 있어도 다시 설정한다. */
  reconnect?: CredId[];
  platforms?: Platform[];
}

/**
 * 마법사가 순회할 목록 — 이미 연결된 것은 제외(멱등·재개 가능),
 * core → ci → marketing 순, 그 안에서 필수 먼저.
 */
export function buildSetupPlan(
  specs: readonly CredSpec[],
  detected: Map<CredId, Detected>,
  opts: PlanOpts,
): CredSpec[] {
  const reconnect = new Set(opts.reconnect ?? []);
  const only = opts.only ? new Set(opts.only) : null;
  const platforms = opts.platforms ?? [];

  return specs.filter((spec) => {
    if (only && !only.has(spec.id)) return false;
    if (spec.id === "mimiseed" && !only && !reconnect.has(spec.id) && !consoleBase(process.env.MIMI_SEED_WEB_BASE)) return false;
    if (reconnect.has(spec.id)) return true;
    const found = detected.get(spec.id);
    // 만료됐거나 7일 안에 만료되는 토큰은 setup 이 알아서 재연결 대상으로 올린다.
    if (found?.freshness === "expired" || found?.freshness === "expiring") return true;
    if (found?.present) return false; // 이미 연결됨 → 건너뜀
    // 플랫폼 전용인데 그 플랫폼이 아니면 굳이 묻지 않는다.
    if (spec.requirement === "platform" && platforms.length > 0 && !platforms.includes(spec.platform!)) {
      return false;
    }
    return true;
  }).sort(
    (a, b) =>
      GROUP_ORDER[a.group] - GROUP_ORDER[b.group] ||
      REQ_ORDER[a.requirement] - REQ_ORDER[b.requirement],
  );
}
