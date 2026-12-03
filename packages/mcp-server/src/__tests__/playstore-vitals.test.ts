import { describe, it, expect, vi } from 'vitest';
import type { OAuth2Client } from 'google-auth-library';
import { errorIssueNumber, listAnomalies, searchErrorIssues, searchErrorReports } from '../playstore/tools.js';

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
    // OR 는 같은 필드끼리만, 그리고 AND 보다 우선이라 괄호로 묶는다.
    expect(params.filter).toBe('(errorIssueType = CRASH OR errorIssueType = ANR) AND versionCode = 42 AND (deviceBrand = "samsung")');
  });

  it('날짜 하나만, 형식 오류, 뒤집힌 기간은 요청 전에 거부', async () => {
    const { auth, request } = fakeAuth();
    await expect(searchErrorIssues(auth, 'com.app', { startDate: '2026-11-01' })).rejects.toThrow();
    await expect(searchErrorIssues(auth, 'com.app', { startDate: '2026/11/01', endDate: '2026-11-02' })).rejects.toThrow();
    await expect(searchErrorIssues(auth, 'com.app', { startDate: '2026-02-30', endDate: '2026-03-02' })).rejects.toThrow();
    await expect(searchErrorIssues(auth, 'com.app', { startDate: '2026-11-08', endDate: '2026-11-01' })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
});

describe('searchErrorReports', () => {
  it('issueId 는 이슈 name 이든 숫자든 errorIssueId 필터가 된다 · 기본 5개', async () => {
    for (const issueId of ['apps/com.app/errorIssues/123', '123']) {
      const { auth, request } = fakeAuth();
      await searchErrorReports(auth, 'com.app', { issueId });
      const arg = call(request);
      expect(arg.url).toBe('https://playdeveloperreporting.googleapis.com/v1beta1/apps/com.app/errorReports:search');
      expect(arg.params).toEqual({ pageSize: 5, filter: 'errorIssueId = 123' });
    }
  });

  it('숫자가 아닌 issueId 는 필터에 끼워 넣지 않고 거부한다', async () => {
    const { auth, request } = fakeAuth();
    await expect(searchErrorReports(auth, 'com.app', { issueId: '1 OR versionCode = 2' })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    expect(errorIssueNumber(' apps/x/errorIssues/987 ')).toBe('987');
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
