import { getMcpOAuthClient } from './constants.js';
import { classifyError } from './errors.js';
import {
  ensureFreshAccessToken, getGoogleAuthAttempt, getStoredTokens, getTokensLastRefreshMs,
  listGoogleProfiles, loginOAuthClient, resolveAccountEmail, startAuth,
} from './google-auth.js';
import { AUTH_DOMAINS, LOGIN_DOMAIN_IDS, summarizeGrantedDomains, type AuthDomainId } from './scopes.js';
import { authMessages } from './messages.js';

/**
 * tokens.json mtime → "Nd Hh ago" 형식 문자열 + 재인증 권고.
 * Google 정책: 7일 미사용 시 미인증 앱 refresh_token revoke 가능.
 * 14일 초과 시 강한 권고, 7일~14일 부드러운 안내.
 */
export function formatLastRefreshHint(lastMs: number | null): { label: string; recommendation?: string } {
  const m = authMessages().refresh;
  if (lastMs === null) return { label: m.mtimeFailed };
  const ageMs = Date.now() - lastMs;
  const days = Math.floor(ageMs / 86_400_000);
  const hours = Math.floor((ageMs % 86_400_000) / 3_600_000);
  const label = days > 0 ? m.daysAgo(days, hours) : m.hoursAgo(hours);
  if (days >= 14) {
    return {
      label,
      recommendation: m.over14,
    };
  }
  if (days >= 7) {
    return {
      label,
      recommendation: m.over7,
    };
  }
  return { label };
}

export async function startGoogleLogin(domains?: readonly AuthDomainId[], profile?: string): Promise<string> {
  // 설정 조회 실패를 분류된 안내로 — raw throw 는 MCP 클라이언트에 마커 문자열만 노출된다.
  let clientId: string;
  let clientSecret: string;
  try {
    ({ clientId, clientSecret } = await getMcpOAuthClient(loginOAuthClient(profile)));
  } catch (e) {
    const p = classifyError(e, { phase: 'login' });
    return `❌ [${p.code}] ${p.message}${p.hint ? `\n→ ${p.hint}` : ''}`;
  }
  const { url, wait } = startAuth(clientId, clientSecret, { domains, profile });
  // fire-and-forget — 토큰은 콜백 서버가 자동 저장
  wait.then(
    () => { /* saved */ },
    (err: Error) => { console.error('[mimi-seed auth]', err.message); },
  );
  const m = authMessages().start;
  const scopeLine = domains?.length
    ? m.scopeSome(domains.map((d) => `${d} (${AUTH_DOMAINS[d].label})`).join(', '))
    : m.scopeAll(LOGIN_DOMAIN_IDS.join(', '));
  return [
    m.linkTitle,
    '',
    url,
    '',
    scopeLine,
    m.profileLine(profile),
    ...m.outro,
  ].join('\n');
}

/** Named profiles use compact JSON. The default login returns a localized report. */
export async function googleLoginStatus(profile?: string): Promise<string> {
  const profiles = listGoogleProfiles();
  const loginAttempt = getGoogleAuthAttempt(profile);
  if (profile !== undefined) {
    const result = await ensureFreshAccessToken(undefined, profile);
    if (result.status === 'unauthenticated' || result.status === 'expired_refresh_failed') {
      return JSON.stringify({ profile, status: result.status, error: result.error, loginAttempt, profiles });
    }
    const accountEmail = await resolveAccountEmail(profile);
    return JSON.stringify({ profile, status: result.status, accountEmail, loginAttempt, profiles });
  }
  const m = authMessages().authStatus;
  const r = await ensureFreshAccessToken();
  const refreshHint = formatLastRefreshHint(getTokensLastRefreshMs());
  const accountLine = r.status === 'fresh' || r.status === 'refreshed'
    ? m.account(await resolveAccountEmail())
    : '';
  const refreshLine = `${accountLine}${m.lastRefresh(refreshHint.label)}\nGoogle profiles: ${JSON.stringify(profiles)}`;
  const recommendation = refreshHint.recommendation ? `\n\n${refreshHint.recommendation}` : '';

  // 도메인 선택형 로그인 이후 토큰은 전체 권한이 아닐 수 있다 — 부여 현황을 함께
  // 보여준다. 유효/갱신된 상태에서만 쓰므로 그 두 arm 에서만 계산한다(불필요한 토큰
  // 재조회 + 도메인 스캔 방지).
  const domainStatusBlock = (): string => {
    const summary = summarizeGrantedDomains(getStoredTokens()?.scope);
    const domainLines: string[] = [];
    if (!summary.known) {
      domainLines.push(m.domainsUnknown);
    } else {
      domainLines.push(m.domains(summary.granted.join(', ')));
      const missing = summary.missing.filter(id => LOGIN_DOMAIN_IDS.includes(id));
      if (missing.length > 0) {
        domainLines.push(m.notGranted(missing.join(', ')));
      }
    }
    return `\n${domainLines.join('\n')}`;
  };

  switch (r.status) {
    case 'unauthenticated':
      return (
        `❌ [${r.error.code}] ${r.error.message}\n` +
        (r.error.hint ? `→ ${r.error.hint}\n\n` : '\n') +
        `Google profiles: ${JSON.stringify(profiles)}\n` +
        m.runInTerminal
      );
    case 'fresh': {
      const min = Math.round(r.msUntilExpiry / 60000);
      return `${m.fresh(min)}\n${refreshLine}${domainStatusBlock()}${recommendation}`;
    }
    case 'refreshed': {
      const min = Math.round(r.msUntilExpiry / 60000);
      return `${m.refreshed(min)}\n${refreshLine}${domainStatusBlock()}${recommendation}`;
    }
    case 'expired_refresh_failed':
      return (
        `${m.refreshFailed}\n` +
        `${m.code(r.error.code)}\n` +
        `   ${r.error.message}\n` +
        (r.error.hint ? `   → ${r.error.hint}\n` : '') +
        `${refreshLine}` +
        // 재로그인 안내는 그것이 실제 해법일 때만 (네트워크/설정 조회 실패엔 무의미)
        (r.error.needsReauth
          ? m.reloginInTerminal
          : '')
      );
  }
}
