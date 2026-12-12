/**
 * 네이버 서치어드바이저 — 검색 노출·색인 도구.
 *
 * 서치어드바이저에는 **공개 웹마스터 API 가 없다**(사이트 등록·사이트맵/RSS 제출·리포트는 콘솔 전용).
 * 자동화할 수 있는 면은 두 가지뿐이라 그것만 다룬다:
 *  - IndexNow: 네이버가 참여 엔진이다. 새/수정/삭제 URL 을 즉시 알린다. 인증 = 사이트에 올린 키 파일.
 *  - 크롤러 관점 점검: 네이버 검색로봇(Yeti)이 보는 robots.txt·상태 코드·리다이렉트·메타 태그를 확인한다.
 * 어느 쪽도 `~/.mimi-seed/` 자격증명을 쓰지 않는다.
 *
 * 점검 대상 사이트의 응답(HTML·robots.txt·헤더)은 **적대적 입력**으로 다룬다: 본문은 상한까지만 읽고,
 * 파싱은 선형 스캔으로만 한다. 정규식 백트래킹이나 무한 버퍼링 한 번이면 stdio 서버 전체가 멈춘다.
 */
import { crawlPage, type RedirectHop } from './crawl.js';
import { parseHttpUrl, readCapped } from './http-utils.js';
import { M } from './messages.js';
import { parseHead, type PageHead } from './metadata.js';
import { inspectDirectives, inspectHead, type IssueLevel, type PageIssue, type ReportIssue } from './page-issues.js';
import type { RobotsVerdict } from './robots.js';

export { ROBOTS_MAX_BYTES, YETI_USER_AGENT, type RedirectHop } from './crawl.js';
export { readCapped } from './http-utils.js';
export {
  INDEXNOW_KEY_PATTERN, INDEXNOW_MAX_URLS, NAVER_INDEXNOW_ENDPOINT, submitIndexNow,
  type IndexNowInput, type IndexNowResult,
} from './index-now.js';
export {
  decodeEntities, linkHeaderCanonical, parseAttrs, parseHead, xRobotsDirectives, type PageHead, type XRobots,
} from './metadata.js';
export type { IssueLevel, PageIssue } from './page-issues.js';

/** HTML 은 이만큼만 읽는다 — head·본문 추정에는 충분하고 메모리는 묶인다. */
export const HTML_MAX_BYTES = 4 * 1024 * 1024;

export interface PageCheck {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string | null;
  redirects: RedirectHop[];
  robotsTxt: {
    url: string;
    status: number | null;
    verdict: RobotsVerdict | null;
    sitemaps: string[];
  };
  directives: { meta: string[]; header: string[]; headerAmbiguous: string[] };
  head: PageHead | null;
  issues: PageIssue[];
  summary: Record<IssueLevel, number>;
}

/** 네이버 검색로봇(Yeti) 관점에서 URL 1개를 점검한다. 쓰기 없음. */
export async function checkPage(input: string): Promise<PageCheck> {
  const start = parseHttpUrl(input, 'url');
  const issues: PageIssue[] = [];
  const add: ReportIssue = (level, code, message) => issues.push({ level, code, message });
  const { current, res, stopped, redirects, robotsTxt } = await crawlPage(start, add);

  const contentType = res.headers.get('content-type');
  let head: PageHead | null = null;
  // 리다이렉트가 중단된 경우 마지막 응답 본문은 이미 폐기했다.
  if (!stopped && contentType && /html/i.test(contentType)) {
    const { text, truncated } = await readCapped(res, HTML_MAX_BYTES);
    head = parseHead(text);
    if (truncated) add('info', 'html_truncated', M().htmlTruncated(HTML_MAX_BYTES / 1024 / 1024));
  } else if (!stopped) {
    await res.body?.cancel();
    add('warn', 'not_html', M().notHtml(contentType));
  }

  const directives = inspectDirectives(res.headers, head, add);
  if (head) inspectHead(current, res.headers, head, add);

  const summary: Record<IssueLevel, number> = { error: 0, warn: 0, info: 0 };
  for (const issue of issues) summary[issue.level] += 1;

  return {
    url: start.href,
    finalUrl: current.href,
    status: res.status,
    contentType,
    redirects,
    robotsTxt,
    directives,
    head,
    issues,
    summary,
  };
}
