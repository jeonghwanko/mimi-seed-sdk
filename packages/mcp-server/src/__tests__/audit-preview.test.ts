import { describe, expect, it } from 'vitest';
import { declaredPreviewTools } from '../lib/audit-log.js';
import { readToolManifest } from '../lib/package-root.js';
import { isConfirmKey } from '../lib/tool-registrar.js';
import { listAllTools } from './helpers.js';

/**
 * 실행 기록의 `preview` 가드 — 확인 플래그를 스스로 처리하는 쓰기·파괴적 도구는 "언제 dry-run 인가" 를
 * `previewWhen` 으로 선언하거나, 왜 선언하지 않는지 여기 적어야 한다. 선언이 없으면 계획만 돌려준 호출이 `ok`
 * ("실행됨") 로 남는다. 레지스트라 가드가 감싸는 파괴적 도구(ownGate 아님)는 가드가 직접 표시하므로 빠진다.
 */
const PREVIEW_NOT_DECLARED: Record<string, string> = {
  youtube_upload_video: 'confirmVisible 은 공개/일부 공개만 막는다 — 없어도 비공개로 업로드된다',
  youtube_update_video_privacy: 'confirmVisible 은 공개/일부 공개 전환만 막는다 — 비공개 전환은 바로 실행된다',
  tiktok_business_publish_video: 'confirmPublish 없이 부르면 예외를 던진다 — 기록은 threw',
};

describe('자체 확인 도구는 dry-run 을 선언한다', () => {
  it('확인 플래그를 가진 (레지스트라 가드 밖) 쓰기·파괴적 도구 전부', async () => {
    const tools = await listAllTools();
    const declared = declaredPreviewTools();
    const kind = new Map<string, { write: boolean; guarded: boolean }>();
    for (const d of Object.values(readToolManifest().domains)) {
      for (const t of d.tools) {
        const destructive = (d.destructive ?? []).includes(t);
        kind.set(t, {
          write: destructive || (d.write ?? []).includes(t),
          guarded: destructive && !(d.ownGate ?? []).includes(t),
        });
      }
    }
    const selfConfirming = tools
      .filter((t) => kind.get(t.name)?.write && !kind.get(t.name)?.guarded)
      .filter((t) => Object.keys((t.inputSchema as { properties?: object }).properties ?? {}).some(isConfirmKey))
      .map((t) => t.name);
    // 가드가 빈 목록을 보고 통과하지 않게 — 두 서버의 대표 도구가 잡혀야 한다.
    expect(selfConfirming).toEqual(expect.arrayContaining(['jenkins_create_credential', 'social_publish', 'appstore_phased_release']));
    const missing = selfConfirming.filter((name) => !declared.has(name) && !(name in PREVIEW_NOT_DECLARED));
    expect(missing, 'previewWhen 으로 dry-run 조건을 선언하거나, PREVIEW_NOT_DECLARED 에 이유를 적으세요').toEqual([]);

    const stale = Object.keys(PREVIEW_NOT_DECLARED).filter((n) => declared.has(n) || !tools.some((t) => t.name === n));
    expect(stale, '선언했거나 없어진 도구는 예외 목록에서 빼세요').toEqual([]);
  });
});
