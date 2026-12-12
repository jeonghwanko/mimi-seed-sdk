import { catalog } from '#core/lang.js';
import type { SubmissionRisk } from './release-readiness.js';

const R = catalog(
  {
    lookupFailed: (title: string) => `조회 실패 — ${title}`,
    lookupFailedDetail: (cause: string) => `이 항목은 위험 분석에서 제외됨. 원인: ${cause}`,
  },
  {
    lookupFailed: (title: string) => `Lookup failed — ${title}`,
    lookupFailedDetail: (cause: string) => `This item is excluded from the risk analysis. Cause: ${cause}`,
  },
);

// Each parallel read owns its error. Callers merge errors in check order, independent of response timing.
export async function readRiskInput<T>(
  call: () => Promise<T>,
  code: string,
  title: string,
): Promise<{ value: T | null; errors: SubmissionRisk[] }> {
  try {
    return { value: await call(), errors: [] };
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    return {
      value: null,
      errors: [{
        level: 'warning',
        code: `API_ERROR_${code}`,
        title: R().lookupFailed(title),
        detail: R().lookupFailedDetail(cause),
      }],
    };
  }
}
