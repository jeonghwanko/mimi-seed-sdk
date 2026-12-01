import { afterEach, describe, expect, it, vi } from 'vitest';
import { __testing } from '../review.js';

afterEach(() => vi.unstubAllEnvs());

// `review` 는 수정이 어느 버전에 들어갔는지, 배포됐는지 모른다. 버그 리포트 답글이 근거 없이
// "곧 고쳐집니다"를 약속하면 그대로 스토어에 게시될 수 있다 — 지침이 그런 약속을 막는지 고정한다.
describe.each([
  ['ko', '수정했다거나 언제 고쳐진다고는 쓰지 마', /수정 예정/],
  ['en', 'Do not say it is fixed or when a fix will ship', /fix is coming/i],
] as const)('bug_report reply guidance (%s)', (lang, required, forbidden) => {
  it('does not promise a fix or a timeline', () => {
    vi.stubEnv('MIMI_SEED_LANG', lang);
    const guide = __testing.sentimentPrompts().bug_report;
    expect(guide).toContain(required);
    expect(guide).not.toMatch(forbidden);
  });
});
