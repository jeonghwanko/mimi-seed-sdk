import { describe, it, expect, vi } from 'vitest';
import type { OAuth2Client } from 'google-auth-library';
import { parseErrorIssueId, listAnomalies, searchErrorIssues, searchErrorReports } from '../playstore/tools.js';

// Android vitals 의 이슈 · 보고서 · 이상 징후 — 세 메서드 모두 GET + 쿼리 파라미터다.
// auth.request 를 모킹해 "어떤 요청을 만드는지"만 본다. 파라미터 이름(interval.startTime.year …,
// activeBetween)은 실제 Reporting API 에 한 번 보내 400 없이 받아들여지는 것을 확인했다.
function fakeAuth() {
  const request = vi.fn().mockResolvedValue({ data: { ok: true } });
  return { auth: { request } as unknown as OAuth2Client, request };
}

interface GetRequest {
  url: string;
  method: string;
  params: Record<string, string | number>;
}
const call = (request: ReturnType<typeof fakeAuth>['request']) => request.mock.calls[0][0] as GetRequest;

describe('searchErrorIssues', () => {
  it('기본: 최근 24시간(interval 없음) · 보고서 수 많은 순 · 20개', async () => {
    const { auth, request } = fakeAuth();
    await searchErrorIssues(auth, 'com.app');
    const arg = call(request);
    expect(arg.method).toBe('GET');
    expect(arg.url).toBe('https://playdeveloperreporting.googleapis.com/v1beta1/apps/com.app/errorIssues:search');
    expect(arg.params).toEqual({ orderBy: 'errorReportCount desc', pageSize: 20 });
  });

  it('날짜는 00:00 UTC 의 시 단위 interval 로, 종류와 버전은 AIP-160 필터로', async () => {
    const { auth, request } = fakeAuth();
    await searchErrorIssues(auth, 'com.app', {
      startDate: '2026-11-01',
      endDate: '2026-11-08',
      types: ['CRASH', 'ANR'],
      versionCode: 42,
      filter: 'deviceBrand = "samsung"',
      includeSampleReport: true,
    });
    const { params } = call(request);
    expect(params).toMatchObject({
      'interval.startTime.year': 2026,
      'interval.startTime.month': 11,
      'interval.startTime.day': 1,
      'interval.startTime.hours': 0,
      'interval.startTime.timeZone.id': 'UTC',
      'interval.endTime.day': 8,
      'interval.endTime.timeZone.id': 'UTC',
      sampleErrorReportLimit: 1,
    });
    // 필터는 CNF(같은 필드 OR 묶음들의 AND)만 받고 OR 가 AND 보다 먼저 묶인다 — 괄호 없이 AND 로 잇는다.
    expect(params.filter).toBe('errorIssueType = CRASH OR errorIssueType = ANR AND versionCode = 42 AND deviceBrand = "samsung"');
  });

  it('날짜 하나만, 형식 오류, 뒤집힌 기간은 요청 전에 거부', async () => {
    const { auth, request } = fakeAuth();
    await expect(searchErrorIssues(auth, 'com.app', { startDate: '2026-11-01' })).rejects.toThrow();
    await expect(searchErrorIssues(auth, 'com.app', { startDate: '2026/11/01', endDate: '2026-11-02' })).rejects.toThrow();
    await expect(searchErrorIssues(auth, 'com.app', { startDate: '2026-02-30', endDate: '2026-03-02' })).rejects.toThrow();
    await expect(searchErrorIssues(auth, 'com.app', { startDate: '2026-11-08', endDate: '2026-11-01' })).rejects.toThrow();
    // Date.UTC 는 0–99 년을 1900 년대로 옮긴다 — 조용히 다른 날짜로 묻지 않게 거부.
    await expect(searchErrorIssues(auth, 'com.app', { startDate: '0026-11-01', endDate: '0026-11-08' })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
});

describe('searchErrorReports', () => {
  it('issueId 는 이슈 name 이든 마지막 조각이든 errorIssueId 필터가 된다 · 기본 5개', async () => {
    for (const issueId of ['apps/com.app/errorIssues/123', '123']) {
      const { auth, request } = fakeAuth();
      await searchErrorReports(auth, 'com.app', { issueId });
      const arg = call(request);
      expect(arg.url).toBe('https://playdeveloperreporting.googleapis.com/v1beta1/apps/com.app/errorReports:search');
      expect(arg.params).toEqual({ pageSize: 5, filter: 'errorIssueId = 123' });
    }
  });

  it('다른 조건을 끼워 넣는 issueId 는 필터에 넣지 않고 거부한다', async () => {
    const { auth, request } = fakeAuth();
    await expect(searchErrorReports(auth, 'com.app', { issueId: '1 OR versionCode = 2' })).rejects.toThrow();
    await expect(searchErrorReports(auth, 'com.app', { issueId: 'a"b' })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    // id 의 모양은 문서가 정하지 않는다 — 숫자로 좁히지 않는다.
    expect(parseErrorIssueId(' apps/x/errorIssues/987 ')).toBe('987');
    expect(parseErrorIssueId('apps/x/aB3_9')).toBe('aB3_9');
    // - 는 AIP-160 의 부정 접두어 — 따옴표 없이 필터에 들어가면 뜻이 바뀔 수 있다.
    expect(() => parseErrorIssueId('a-b')).toThrow();
  });

  // 샘플 보고서 name 을 issueId 로 넘기면 errorIssueId = <보고서 번호> 가 되어 빈 결과가 조용히 나온다.
  it('보고서 name 은 issueId 로 받지 않는다', () => {
    expect(() => parseErrorIssueId('apps/x/errorReports/55')).toThrow();
  });
});

describe('listAnomalies', () => {
  it('기간 없음 → 필터 없이 최근 것부터', async () => {
    const { auth, request } = fakeAuth();
    await listAnomalies(auth, 'com.app');
    const arg = call(request);
    expect(arg.url).toBe('https://playdeveloperreporting.googleapis.com/v1beta1/apps/com.app/anomalies');
    expect(arg.params).toEqual({ pageSize: 20 });
  });

  it('한쪽만 주면 다른 쪽은 UNBOUNDED 인 activeBetween', async () => {
    const a = fakeAuth();
    await listAnomalies(a.auth, 'com.app', { startDate: '2026-11-01' });
    expect(call(a.request).params.filter).toBe('activeBetween("2026-11-01T00:00:00Z", UNBOUNDED)');
    const b = fakeAuth();
    await listAnomalies(b.auth, 'com.app', { startDate: '2026-11-01', endDate: '2026-11-08' });
    expect(call(b.request).params.filter).toBe('activeBetween("2026-11-01T00:00:00Z", "2026-11-08T00:00:00Z")');
    const c = fakeAuth();
    await expect(listAnomalies(c.auth, 'com.app', { startDate: '2026-11-08', endDate: '2026-11-01' })).rejects.toThrow();
  });
});
