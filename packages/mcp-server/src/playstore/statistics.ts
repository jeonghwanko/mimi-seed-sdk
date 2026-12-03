// Play Developer Reporting API / Android vitals 통계.
// playstore/tools.ts 가 이 모듈을 그대로 re-export 한다 — 호출부는 tools.js 경로를 계속 쓴다.

import type { OAuth2Client, JWT } from 'google-auth-library';
import { catalog } from '#core/lang.js';

const M = catalog(
  {
    badDate: (date: string) => `날짜는 YYYY-MM-DD 형식이어야 해: ${date}`,
    badRange: (start: string, end: string) => `종료일(${end})은 시작일(${start})보다 뒤여야 해`,
    halfRange: '시작일과 종료일은 함께 지정하거나 둘 다 생략해야 해 (생략하면 최근 24시간)',
    badIssueId: (id: string) => `오류 이슈 id 는 playstore_list_vitals_issues 가 준 이슈 name 이나 그 마지막 조각(영문·숫자·_)이어야 해. 보고서 name 은 받지 않아: ${id}`,
  },
  {
    badDate: (date: string) => `Dates must be in YYYY-MM-DD format: ${date}`,
    badRange: (start: string, end: string) => `The end date (${end}) must be after the start date (${start})`,
    halfRange: 'Pass both the start and end date, or neither (neither means the last 24 hours)',
    badIssueId: (id: string) => `An error issue id must be an issue name from playstore_list_vitals_issues or its last segment (letters, digits and _). Report names are not accepted: ${id}`,
  },
);

export type PlayVitalsMetricSet = 'anrRate' | 'crashRate' | 'errorCount';

export interface PlayStatisticsQuery {
  metricSet?: PlayVitalsMetricSet;
  startDate: string;
  endDate: string;
  aggregationPeriod?: 'DAILY' | 'HOURLY';
  dimensions?: string[];
  metrics?: string[];
  filter?: string;
  pageSize?: number;
  pageToken?: string;
  userCohort?: 'OS_PUBLIC' | 'APP_TESTERS' | 'OS_BETA';
  timeZone?: string;
}

const REPORTING_API_BASE = 'https://playdeveloperreporting.googleapis.com/v1beta1';

const METRIC_SET_RESOURCE: Record<PlayVitalsMetricSet, string> = {
  anrRate: 'anrRateMetricSet',
  crashRate: 'crashRateMetricSet',
  errorCount: 'errorCountMetricSet',
};

const DEFAULT_METRICS: Record<PlayVitalsMetricSet, string[]> = {
  anrRate: ['anrRate', 'userPerceivedAnrRate', 'distinctUsers'],
  crashRate: ['crashRate', 'userPerceivedCrashRate', 'distinctUsers'],
  errorCount: ['errorReportCount', 'distinctUsers'],
};

function dateToReportingDateTime(date: string, timeZone: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new Error(M().badDate(date));
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    timeZone: { id: timeZone },
  };
}

// ─── Play Developer Reporting API / Android vitals ───
//
// ⚠️ DRIFT 주의 — getStatistics 의 요청 빌드 규칙(타임존 HOURLY=UTC, errorCount→reportType,
//    userCohort 게이팅, default 차원/metric)은 웹 콘솔 리포의 복제본과 동일해야 합니다:
//      web:  src/lib/mcp/tools/play-vitals.ts (buildPlayVitalsRequest)
//    양쪽 모두 contract 테스트로 잠겨 있음:
//      sdk:  src/__tests__/playstore-statistics.test.ts
//      web:  src/__tests__/play-vitals.test.ts
//    규칙 변경 시 양쪽 코드 + 양쪽 테스트를 함께 수정하세요.

export async function getStatistics(
  auth: OAuth2Client | JWT,
  packageName: string,
  query: PlayStatisticsQuery,
) {
  const metricSet = query.metricSet ?? 'anrRate';
  const resource = METRIC_SET_RESOURCE[metricSet];
  const period = query.aggregationPeriod ?? 'DAILY';
  // Reporting API는 집계 단위별 지원 timezone이 고정: HOURLY=UTC, DAILY=America/Los_Angeles.
  // 단일 default를 모든 period에 쓰면 HOURLY가 INVALID_ARGUMENT로 실패한다.
  const timeZone =
    query.timeZone ?? (period === 'HOURLY' ? 'UTC' : 'America/Los_Angeles');
  // errorCountMetricSet은 reportType dimension이 필수 — default에 포함하지 않으면 실패.
  const dimensions =
    query.dimensions ??
    (metricSet === 'errorCount' ? ['reportType', 'versionCode'] : ['versionCode']);
  const url = `${REPORTING_API_BASE}/apps/${encodeURIComponent(packageName)}/${resource}:query`;

  const res = await auth.request({
    url,
    method: 'POST',
    data: {
      timelineSpec: {
        aggregationPeriod: period,
        startTime: dateToReportingDateTime(query.startDate, timeZone),
        endTime: dateToReportingDateTime(query.endDate, timeZone),
      },
      dimensions,
      metrics: query.metrics ?? DEFAULT_METRICS[metricSet],
      ...(query.filter ? { filter: query.filter } : {}),
      ...(query.pageSize ? { pageSize: query.pageSize } : {}),
      ...(query.pageToken ? { pageToken: query.pageToken } : {}),
      // userCohort는 anrRate/crashRate만 지원 (errorCount에 보내면 INVALID_ARGUMENT).
      ...(query.userCohort && metricSet !== 'errorCount'
        ? { userCohort: query.userCohort }
        : {}),
    },
  });

  return res.data;
}

// ─── Android vitals: 오류 이슈 · 오류 보고서 · 이상 징후 ───
//
// 위 getStatistics 는 비율·건수(시계열)를 준다. 아래는 "무엇이 터졌나"다 — 크래시/ANR 묶음(이슈),
// 그 묶음의 실제 보고서(스택 트레이스), 그리고 Play 가 "평소보다 나빠졌다"고 표시한 이상 징후.
// 세 메서드 모두 GET + 쿼리 파라미터다. 이슈·보고서의 interval 은 시 단위 UTC 만 받는다(문서 규칙) —
// 날짜만 받아 00:00 UTC 로 만든다. interval 을 비우면 API 가 최근 24시간을 쓴다.

export type VitalsErrorType = 'CRASH' | 'ANR' | 'NON_FATAL';

export interface VitalsErrorFilter {
  startDate?: string;
  endDate?: string;
  types?: VitalsErrorType[];
  versionCode?: number;
  /** AIP-160 조건 — 위 필드로 만든 조건과 AND 로 묶인다. */
  filter?: string;
  pageSize?: number;
  pageToken?: string;
}

function utcMidnight(date: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new Error(M().badDate(date));
  // Date.UTC 는 0–99 년을 1900 년대로 옮긴다 — 1970 이전은 vitals 에 있을 수 없으니 거부한다.
  if (Number(match[1]) < 1970) throw new Error(M().badDate(date));
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (d.getUTCMonth() !== Number(match[2]) - 1) throw new Error(M().badDate(date));
  return d;
}

/** `interval.startTime.year` … 형태의 쿼리 파라미터 (gRPC 트랜스코딩). 날짜가 없으면 빈 객체 = 최근 24시간. */
function intervalParams(startDate?: string, endDate?: string): Record<string, string | number> {
  if (!startDate && !endDate) return {};
  if (!startDate || !endDate) throw new Error(M().halfRange);
  const start = utcMidnight(startDate);
  const end = utcMidnight(endDate);
  if (end <= start) throw new Error(M().badRange(startDate, endDate));
  const params: Record<string, string | number> = {};
  for (const [edge, d] of [['startTime', start], ['endTime', end]] as const) {
    params[`interval.${edge}.year`] = d.getUTCFullYear();
    params[`interval.${edge}.month`] = d.getUTCMonth() + 1;
    params[`interval.${edge}.day`] = d.getUTCDate();
    params[`interval.${edge}.hours`] = 0;
    params[`interval.${edge}.timeZone.id`] = 'UTC';
  }
  return params;
}

/**
 * 필드별 조건을 AIP-160 으로. 필터는 "같은 필드의 OR 묶음들을 AND 로 이은" 형태(CNF)만 받고, OR 가 AND 보다
 * 먼저 묶이므로 괄호가 필요 없다(문서 규칙). 괄호로 감싸면 사용자 조건 안의 AND 가 CNF 를 벗어나 400 이 될 수
 * 있어서, 그냥 AND 로 잇는다.
 */
function errorFilter(f: VitalsErrorFilter, extra: string[] = []): string | undefined {
  const parts: string[] = [];
  if (f.types?.length) parts.push(f.types.map((t) => `errorIssueType = ${t}`).join(' OR '));
  if (f.versionCode !== undefined) parts.push(`versionCode = ${f.versionCode}`);
  parts.push(...extra);
  if (f.filter?.trim()) parts.push(f.filter.trim());
  return parts.length ? parts.join(' AND ') : undefined;
}

function vitalsBase(packageName: string) {
  return `${REPORTING_API_BASE}/apps/${encodeURIComponent(packageName)}`;
}

/**
 * 이슈 name(`apps/<pkg>/…/<id>`)이나 `<id>` → `<id>`. 문서는 name 을 `apps/{app}/{issue}` 로만 밝히고 id 의 모양은
 * 정하지 않는다(실제 API 는 `errorIssueId = abc` 도 받는다) — 그래서 숫자로 좁히지 않고, 필터에 그대로 들어가니
 * 영문·숫자·_ 만 받아 다른 조건을 끼워 넣지 못하게 한다(`-` 는 AIP-160 의 부정 접두어라 뺀다). 보고서 name 에
 * `errorReports` 조각이 있으면 이슈로 받지 않는다 — 실제 보고서 name 에 그 조각이 있는지는 데이터로 확인하지 못했다.
 */
export function parseErrorIssueId(id: string): string {
  const parts = id.trim().split('/');
  const last = parts.pop() ?? '';
  if (!/^[A-Za-z0-9_]+$/.test(last) || parts.includes('errorReports')) throw new Error(M().badIssueId(id));
  return last;
}

export interface VitalsIssueQuery extends VitalsErrorFilter {
  orderBy?: 'errorReportCount desc' | 'distinctUsers desc';
  includeSampleReport?: boolean;
}

/** vitals.errors.issues.search — 크래시/ANR 을 원인별로 묶은 이슈 목록 (보고서 수·영향 사용자·첫/마지막 버전). */
export async function searchErrorIssues(auth: OAuth2Client | JWT, packageName: string, query: VitalsIssueQuery = {}) {
  const filter = errorFilter(query);
  const res = await auth.request({
    url: `${vitalsBase(packageName)}/errorIssues:search`,
    method: 'GET',
    params: {
      ...intervalParams(query.startDate, query.endDate),
      orderBy: query.orderBy ?? 'errorReportCount desc',
      pageSize: query.pageSize ?? 20,
      ...(filter ? { filter } : {}),
      ...(query.includeSampleReport ? { sampleErrorReportLimit: 1 } : {}),
      ...(query.pageToken ? { pageToken: query.pageToken } : {}),
    },
  });
  return res.data;
}

export interface VitalsReportQuery extends VitalsErrorFilter {
  issueId?: string;
}

/** vitals.errors.reports.search — 개별 오류 보고서 (reportText 에 스택 트레이스, 기기·OS·앱 버전). */
export async function searchErrorReports(auth: OAuth2Client | JWT, packageName: string, query: VitalsReportQuery = {}) {
  const filter = errorFilter(query, query.issueId ? [`errorIssueId = ${parseErrorIssueId(query.issueId)}`] : []);
  const res = await auth.request({
    url: `${vitalsBase(packageName)}/errorReports:search`,
    method: 'GET',
    params: {
      ...intervalParams(query.startDate, query.endDate),
      pageSize: query.pageSize ?? 5,
      ...(filter ? { filter } : {}),
      ...(query.pageToken ? { pageToken: query.pageToken } : {}),
    },
  });
  return res.data;
}

export interface VitalsAnomalyQuery {
  /** 이 날(00:00 UTC)부터 활성인 이상 징후. 생략하면 처음부터. */
  startDate?: string;
  /** 이 날(00:00 UTC) 전까지. 생략하면 지금까지. */
  endDate?: string;
  pageSize?: number;
  pageToken?: string;
}

/** anomalies.list — Play 가 "평소보다 나빠졌다"고 감지한 지표 구간 (지표·차원·기간). */
export async function listAnomalies(auth: OAuth2Client | JWT, packageName: string, query: VitalsAnomalyQuery = {}) {
  const bound = (date?: string) => (date ? `"${utcMidnight(date).toISOString().slice(0, 19)}Z"` : 'UNBOUNDED');
  if (query.startDate && query.endDate && utcMidnight(query.endDate) <= utcMidnight(query.startDate)) {
    throw new Error(M().badRange(query.startDate, query.endDate));
  }
  const res = await auth.request({
    url: `${vitalsBase(packageName)}/anomalies`,
    method: 'GET',
    params: {
      ...(query.startDate || query.endDate
        ? { filter: `activeBetween(${bound(query.startDate)}, ${bound(query.endDate)})` }
        : {}),
      pageSize: query.pageSize ?? 20,
      ...(query.pageToken ? { pageToken: query.pageToken } : {}),
    },
  });
  return res.data;
}
