// Play 403 안내용 호출 주체 — 실제 요청에 쓰인 auth 객체 + 그 SA 가 어느 파일에서 왔는지.
// playstore/tools.ts 가 re-export 하지 않는다 (wrapDomain 프록시를 거칠 이유가 없는 에러 경로 헬퍼).

import { describeAuthCaller } from '../lib/auth-caller.js';
import { hasPackageServiceAccount } from '../auth/playstore-auth.js';
import { resolveAccount } from '#core/project-accounts.js';
import type { PlayCaller } from './errors.js';

/**
 * requirePlayStoreAuth 는 전용 SA → 기본 SA → 로그인 순으로 고른다. SA JWT 로 호출됐는데 이
 * 패키지 전용 SA 가 없다면, 그 호출은 기본 SA 로 나간 것이다. 에러 경로 전용이라 throw 하지 않는다.
 */
export function describePlayCaller(auth: unknown, packageName?: string): PlayCaller | undefined {
  const base = describeAuthCaller(auth);
  if (!base) return undefined;
  try {
    if (base.kind === 'service-account') {
      if (!packageName) return base;
      return { ...base, source: hasPackageServiceAccount(packageName) ? 'package' : 'default' };
    }
    if (!base.email) {
      const email = resolveAccount('playstore', { packageName })?.email;
      if (email) return { ...base, email };
    }
  } catch {
    // 표시용 정보일 뿐 — 못 읽으면 아는 만큼만 안내한다
  }
  return base;
}
