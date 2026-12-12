import { fetchWithTimeout } from '../lib/http.js';
import { readCapped } from './http-utils.js';
import { M } from './messages.js';
import type { ReportIssue } from './page-issues.js';
import { isAllowed, parseRobots, type ParsedRobots, type RobotsVerdict } from './robots.js';

/** 네이버가 공개한 검색로봇 User-Agent. UA 로 봇을 막는 서버를 잡아내려고 그대로 보낸다. */
export const YETI_USER_AGENT = 'Mozilla/5.0 (compatible; Yeti/1.1; +https://naver.me/spd)';

/** Yeti UA 가 거절됐을 때 "UA 차단인가"를 가르는 비교용 브라우저 UA. */
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

const ACCEPT = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8';
const MAX_REDIRECTS = 5;

/** RFC 9309: 크롤러는 robots.txt 를 최소 500 KiB 까지 해석해야 한다. 그 이상은 버린다. */
export const ROBOTS_MAX_BYTES = 500 * 1024;

export interface RedirectHop {
  url: string;
  status: number;
  location: string;
}

interface RobotsFetch {
  url: string;
  status: number | null;
  /** 5xx·429·네트워크 오류 — 크롤러는 사이트 전체를 막힌 것으로 본다(RFC 9309 는 5xx, Google 은 429 도). */
  unreachable: boolean;
  parsed: ParsedRobots;
  error?: string;
}

async function fetchRobots(origin: string): Promise<RobotsFetch> {
  const url = `${origin}/robots.txt`;
  try {
    const res = await fetchWithTimeout(url, { headers: { 'user-agent': YETI_USER_AGENT } });
    if (res.ok) {
      const { text } = await readCapped(res, ROBOTS_MAX_BYTES);
      return { url, status: res.status, unreachable: false, parsed: parseRobots(text) };
    }
    await res.body?.cancel();
    // 4xx = robots.txt 없음 → 전부 허용. 5xx·429 = 접근 불가 → 전부 차단으로 취급.
    return {
      url, status: res.status, unreachable: res.status >= 500 || res.status === 429, parsed: { groups: [], sitemaps: [] },
    };
  } catch (err) {
    return {
      url, status: null, unreachable: true, parsed: { groups: [], sitemaps: [] },
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function followRedirects(start: URL, add: ReportIssue) {
  const headers = { 'user-agent': YETI_USER_AGENT, accept: ACCEPT };

  // 리다이렉트를 직접 따라가며 체인을 남긴다 — 302 로 옮긴 페이지는 원래 URL 이 색인에 남기 쉽다.
  const redirects: RedirectHop[] = [];
  let current = start;
  let res: Response;
  /** 체인이 끝나지 않고 멈췄다(순환·깨진 Location) — 마지막 응답은 3xx 라 읽을 페이지가 없다. */
  let stopped = false;
  for (;;) {
    res = await fetchWithTimeout(current, { headers, redirect: 'manual' });
    const location = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !location) break;
    await res.body?.cancel();
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      stopped = true;
      add('error', 'redirect_invalid', M().redirectInvalid(current.href, JSON.stringify(location)));
      break;
    }
    next.hash = '';
    redirects.push({ url: current.href, status: res.status, location: next.href });
    if (redirects.length > MAX_REDIRECTS || redirects.some((hop) => hop.url === next.href)) {
      stopped = true;
      add('error', 'redirect_loop', M().redirectLoop(redirects.length));
      break;
    }
    current = next;
  }

  const temporary = redirects.filter((hop) => hop.status !== 301 && hop.status !== 308);
  if (temporary.length > 0) {
    add('warn', 'redirect_temporary',
      M().redirectTemporary(temporary.map((h) => h.status).join(', ')));
  }
  if (current.protocol !== 'https:') add('warn', 'not_https', M().notHttps);
  return { redirects, current, res, stopped };
}

async function checkRobots(start: URL, redirects: RedirectHop[], current: URL, add: ReportIssue) {
  // robots.txt — 시작 URL, 중간 경유지, 최종 URL 모두 Yeti 가 긁을 수 있어야 끝까지 따라간다.
  const robotsCache = new Map<string, Promise<RobotsFetch>>();
  const robotsFor = (origin: string) => {
    let pending = robotsCache.get(origin);
    if (!pending) {
      pending = fetchRobots(origin);
      robotsCache.set(origin, pending);
    }
    return pending;
  };
  const hops = new Map<string, URL>([[start.href, start]]);
  for (const hop of redirects) hops.set(hop.location, new URL(hop.location));
  const finalRobots = await robotsFor(current.origin);
  let finalVerdict: RobotsVerdict | null = null;
  const unreachableReported = new Set<string>();
  for (const target of hops.values()) {
    const robots = await robotsFor(target.origin);
    if (robots.unreachable) {
      if (!unreachableReported.has(robots.url)) {
        unreachableReported.add(robots.url);
        add('error', 'robots_unreachable',
          M().robotsUnreachable(robots.url, robots.status ?? robots.error));
      }
      continue;
    }
    const verdict = isAllowed(robots.parsed, target.pathname + target.search);
    if (target.href === current.href) finalVerdict = verdict;
    if (!verdict.allowed) {
      const via = verdict.group === 'crawler' ? 'User-agent: Yeti' : 'User-agent: *';
      add('error', 'robots_blocked',
        M().robotsBlocked(target.href, via, verdict.matchedRule?.pattern));
    }
  }
  if (!finalRobots.unreachable && finalRobots.parsed.sitemaps.length === 0) {
    add('info', 'no_sitemap_in_robots',
      M().noSitemap);
  }
  return {
    url: finalRobots.url,
    status: finalRobots.status,
    verdict: finalVerdict,
    sitemaps: finalRobots.parsed.sitemaps,
  };
}

export async function crawlPage(start: URL, add: ReportIssue) {
  const { redirects, current, res, stopped } = await followRedirects(start, add);
  const robotsTxt = await checkRobots(start, redirects, current, add);

  if (res.status !== 200) {
    add('error', 'http_status', M().httpStatus(res.status));
    if (!stopped) {
      // Yeti UA 만 막히는가? WAF 는 IP 가 네이버가 아닌 "가짜 Yeti" 를 거르기도 해서, 진짜 Yeti 는 통과할 수 있다.
      try {
        const probe = await fetchWithTimeout(current, { headers: { 'user-agent': BROWSER_USER_AGENT, accept: ACCEPT }, redirect: 'manual' });
        await probe.body?.cancel();
        if (probe.status === 200) {
          add('warn', 'ua_blocked',
            M().uaBlocked(res.status));
        }
      } catch {
        // 비교 요청 실패는 진단을 바꾸지 않는다.
      }
    }
  }
  return { current, res, stopped, redirects, robotsTxt };
}
