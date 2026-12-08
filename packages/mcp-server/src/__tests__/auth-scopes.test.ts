import { describe, it, expect } from 'vitest';
import {
  AUTH_DOMAINS,
  ALL_SCOPES,
  DOMAIN_IDS,
  LOGIN_DOMAIN_IDS,
  CLOUD_PLATFORM_SCOPE,
  GSC_READONLY_SCOPE,
  GSC_WRITE_SCOPE,
  scopesForDomains,
  domainsForScope,
  parseDomainList,
  summarizeGrantedDomains,
  isPreTrackingScope,
  mergeScopeStrings,
  PLAY_DEVELOPER_REPORTING_SCOPE,
} from '../auth/scopes.js';

describe('auth/scopes — 도메인 → 스코프 매핑 SSOT', () => {
  it('ALL_SCOPES 는 선택형 도입 전 full-scope 목록과 정확히 일치한다 (스코프 무단 증감 방지)', () => {
    // OAuth 앱 심사(verification) 대상 목록이기도 하다 — 여기서 스코프가 소리 없이
    // 빠지면 기존 사용자 도구가 죽고, 늘어나면 심사 범위가 넓어진다. 둘 다 의도적 변경일 때만.
    expect([...ALL_SCOPES].sort()).toEqual(
      [
        'https://www.googleapis.com/auth/firebase',
        'https://www.googleapis.com/auth/cloud-platform',
        'https://www.googleapis.com/auth/admob.readonly',
        'https://www.googleapis.com/auth/admob.monetization',
        'https://www.googleapis.com/auth/androidpublisher',
        'https://www.googleapis.com/auth/playdeveloperreporting',
        'https://www.googleapis.com/auth/adwords',
        'https://www.googleapis.com/auth/webmasters',
        'https://www.googleapis.com/auth/analytics.edit',
        'https://www.googleapis.com/auth/analytics.readonly',
        'https://www.googleapis.com/auth/youtube.force-ssl',
        'https://www.googleapis.com/auth/youtube.readonly',
        'https://www.googleapis.com/auth/yt-analytics.readonly',
        'https://www.googleapis.com/auth/drive.file',
      ].sort(),
    );
  });

  it('채널 조회 권한만 YouTube 조회·분석 도메인이 공유하고, 복구 안내는 최소 권한을 먼저 제시한다', () => {
    for (const id of DOMAIN_IDS) {
      expect(AUTH_DOMAINS[id].scopes.length).toBeGreaterThan(0);
      for (const scope of AUTH_DOMAINS[id].scopes) {
        const expected = scope === AUTH_DOMAINS.youtube_readonly.scopes[0]
          ? ['youtube_readonly', 'youtube_analytics']
          : [id];
        expect(domainsForScope(scope)).toEqual(expected);
      }
    }
  });

  it('scopesForDomains: 미지정/빈 배열이면 전체, 서브셋이면 해당 도메인 스코프만', () => {
    expect(scopesForDomains()).toEqual([...ALL_SCOPES]);
    expect(scopesForDomains([])).toEqual([...ALL_SCOPES]);
    expect(scopesForDomains(['ga4'])).toEqual([
      'https://www.googleapis.com/auth/analytics.edit',
      'https://www.googleapis.com/auth/analytics.readonly',
    ]);
    expect(scopesForDomains(['gcp', 'googleads'])).toEqual([
      'https://www.googleapis.com/auth/cloud-platform',
      'https://www.googleapis.com/auth/adwords',
    ]);
    // 중복 도메인은 dedupe
    expect(scopesForDomains(['gsc', 'gsc'])).toEqual(['https://www.googleapis.com/auth/webmasters']);
    expect(scopesForDomains(['gsc_readonly'])).toEqual(['https://www.googleapis.com/auth/webmasters.readonly']);
    expect(scopesForDomains(['gsc_readonly', 'gsc'])).toEqual([GSC_WRITE_SCOPE]);
    // playstore 는 androidpublisher + Developer Reporting(vitals) 두 개를 함께 요청해야 한다.
    expect(scopesForDomains(['playstore'])).toEqual([
      'https://www.googleapis.com/auth/androidpublisher',
      'https://www.googleapis.com/auth/playdeveloperreporting',
    ]);
    expect(scopesForDomains(['youtube_readonly'])).toEqual(['https://www.googleapis.com/auth/youtube.readonly']);
    expect(scopesForDomains(['youtube_analytics'])).toEqual([
      'https://www.googleapis.com/auth/youtube.readonly',
      'https://www.googleapis.com/auth/yt-analytics.readonly',
    ]);
  });

  it('domainsForScope: cloud-platform → gcp (INSUFFICIENT_SCOPE 안내에 사용)', () => {
    expect(domainsForScope(CLOUD_PLATFORM_SCOPE)).toEqual(['gcp']);
    expect(domainsForScope('https://www.googleapis.com/auth/analytics.readonly')).toEqual(['ga4']);
    expect(domainsForScope('https://www.googleapis.com/auth/youtube.force-ssl')).toEqual(['youtube']);
    expect(domainsForScope('https://www.googleapis.com/auth/yt-analytics.readonly')).toEqual(['youtube_analytics']);
    expect(domainsForScope('https://www.googleapis.com/auth/playdeveloperreporting')).toEqual(['playstore']);
    expect(domainsForScope(GSC_READONLY_SCOPE)).toEqual(['gsc_readonly']);
    expect(domainsForScope(GSC_WRITE_SCOPE)).toEqual(['gsc']);
    expect(domainsForScope('https://example.com/unknown')).toEqual([]);
  });

  it('PLAY_DEVELOPER_REPORTING_SCOPE 는 playstore 도메인에서 파생돼 리터럴과 어긋나지 않는다', () => {
    // 파생(AUTH_DOMAINS.playstore.scopes[1])이므로 도메인 배열을 재정렬/변경하면 여기서 깨진다 —
    // SA(const) 와 OAuth pre-flight(도메인) 가 다른 문자열을 보는 드리프트를 원천 차단.
    expect(PLAY_DEVELOPER_REPORTING_SCOPE).toBe('https://www.googleapis.com/auth/playdeveloperreporting');
    expect(AUTH_DOMAINS.playstore.scopes).toContain(PLAY_DEVELOPER_REPORTING_SCOPE);
  });

  it('새 로그인에서 YouTube 권한만 제외하고 기존 부여 기록은 유지한다', () => {
    expect(scopesForDomains(LOGIN_DOMAIN_IDS)).toEqual(ALL_SCOPES.filter(s => !/auth\/(youtube|yt-analytics)/.test(s)));
    for (const id of ['youtube', 'youtube_readonly', 'youtube_analytics']) {
      expect(parseDomainList('ga4,' + id)).toEqual({ domains: ['ga4'], invalid: [id] });
    }
  });

  it('parseDomainList: 공백 허용, dedupe, 잘못된 id 는 invalid 로 분리', () => {
    expect(parseDomainList('ga4, googleads')).toEqual({ domains: ['ga4', 'googleads'], invalid: [] });
    expect(parseDomainList('ga4,ga4')).toEqual({ domains: ['ga4'], invalid: [] });
    expect(parseDomainList('ga4,nope,adwords')).toEqual({ domains: ['ga4'], invalid: ['nope', 'adwords'] });
    expect(parseDomainList('')).toEqual({ domains: [], invalid: [] });
  });

  it('summarizeGrantedDomains: 도메인 스코프가 전부 있어야 granted, scope 미기록은 known=false', () => {
    const full = summarizeGrantedDomains([...ALL_SCOPES].join(' '));
    expect(full.known).toBe(true);
    expect(full.granted).toEqual([...DOMAIN_IDS]);
    expect(full.missing).toEqual([]);

    // admob 은 스코프 2개 — 하나만 있으면 missing
    const partial = summarizeGrantedDomains(
      'https://www.googleapis.com/auth/admob.readonly https://www.googleapis.com/auth/webmasters',
    );
    expect(partial.granted).toEqual(['gsc', 'gsc_readonly']);
    expect(partial.missing).toContain('admob');

    expect(summarizeGrantedDomains(undefined)).toEqual({ known: false, granted: [], missing: [] });
    const gscReadOnly = summarizeGrantedDomains(GSC_READONLY_SCOPE);
    expect(gscReadOnly.granted).toEqual(['gsc_readonly']);
    expect(gscReadOnly.missing).toContain('gsc');
  });

  it('isPreTrackingScope: 추적 이전 스코프만 true, GA4 및 미래 신규 스코프는 false (안전한 쪽 동결)', () => {
    expect(isPreTrackingScope(CLOUD_PLATFORM_SCOPE)).toBe(true);
    expect(isPreTrackingScope('https://www.googleapis.com/auth/androidpublisher')).toBe(true);
    expect(isPreTrackingScope('https://www.googleapis.com/auth/analytics.edit')).toBe(false);
    expect(isPreTrackingScope('https://www.googleapis.com/auth/analytics.readonly')).toBe(false);
    expect(isPreTrackingScope('https://www.googleapis.com/auth/youtube.force-ssl')).toBe(false);
    expect(isPreTrackingScope(GSC_WRITE_SCOPE)).toBe(true);
    expect(isPreTrackingScope(GSC_READONLY_SCOPE)).toBe(false);
    // Developer Reporting 은 추적 도입 이후 추가된 스코프 — 구 토큰은 미보유로 봐야
    // vitals 통계에서 재로그인을 정확히 안내한다.
    expect(isPreTrackingScope('https://www.googleapis.com/auth/playdeveloperreporting')).toBe(false);
    // 미래에 추가될 임의의 신규 스코프는 동결 스냅샷에 없으므로 자동으로 false(미보유) —
    // 목록 갱신을 잊어도 pre-flight 가 무력화되지 않는다는 게 핵심 불변식.
    expect(isPreTrackingScope('https://www.googleapis.com/auth/some.future.scope')).toBe(false);
  });

  it('mergeScopeStrings: 합집합 + dedupe, undefined/빈 값 무시 (누적 scope 저장용)', () => {
    expect(mergeScopeStrings('a b', 'b c')).toBe('a b c');
    expect(mergeScopeStrings(undefined, 'a b')).toBe('a b');
    expect(mergeScopeStrings('a b', undefined)).toBe('a b');
    expect(mergeScopeStrings(undefined, undefined)).toBe('');
    expect(mergeScopeStrings('', 'a')).toBe('a');
    // 좁은 재로그인 시나리오: 기존 firebase 기록 + 이번 GA4 응답 → 둘 다 유지
    const prior = 'https://www.googleapis.com/auth/firebase';
    const now = AUTH_DOMAINS.ga4.scopes.join(' ');
    const merged = mergeScopeStrings(prior, now).split(' ');
    expect(merged).toContain('https://www.googleapis.com/auth/firebase');
    expect(merged).toContain('https://www.googleapis.com/auth/analytics.edit');
  });
});
