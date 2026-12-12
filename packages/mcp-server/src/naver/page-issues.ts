import { M } from './messages.js';
import { linkHeaderCanonical, xRobotsDirectives, type PageHead } from './metadata.js';

/** 원본 HTML 의 보이는 글자 수가 이보다 적으면 JS 렌더링 의존으로 본다. */
const THIN_TEXT_CHARS = 200;

export type IssueLevel = 'error' | 'warn' | 'info';

export interface PageIssue {
  level: IssueLevel;
  code: string;
  message: string;
}

export type ReportIssue = (level: IssueLevel, code: string, message: string) => void;

export function inspectDirectives(headers: Headers, head: PageHead | null, add: ReportIssue) {
  const xRobots = xRobotsDirectives(headers.get('x-robots-tag'));
  const blocks = (list: string[]) => list.includes('noindex') || list.includes('none');
  const sources = [
    ...(blocks(xRobots.applies) ? ['X-Robots-Tag'] : []),
    ...(blocks(head?.robots ?? []) ? ['meta robots/yeti'] : []),
  ];
  if (sources.length > 0) add('error', 'noindex', M().noindex(sources.join(', ')));
  else if (blocks(xRobots.ambiguous)) {
    add('warn', 'noindex_ambiguous',
      M().noindexAmbiguous(headers.get('x-robots-tag')));
  }
  if ([...xRobots.applies, ...(head?.robots ?? [])].includes('nofollow')) {
    add('warn', 'nofollow', M().nofollow);
  }
  return { meta: head?.robots ?? [], header: xRobots.applies, headerAmbiguous: xRobots.ambiguous };
}

export function inspectHead(current: URL, headers: Headers, head: PageHead, add: ReportIssue): void {
  const canonicalRaw = head.canonical ?? linkHeaderCanonical(headers.get('link'));
  if (canonicalRaw) {
    let base = current;
    try {
      if (head.base) base = new URL(head.base, current);
    } catch {
      // 깨진 <base href> 는 무시하고 문서 URL 기준으로 푼다.
    }
    let canonical: URL | null = null;
    try {
      canonical = new URL(canonicalRaw, base);
      canonical.hash = '';
    } catch {
      add('warn', 'canonical_invalid', M().canonicalInvalid(JSON.stringify(canonicalRaw)));
    }
    if (canonical && canonical.href !== current.href) {
      add('warn', 'canonical_mismatch', M().canonicalMismatch(canonical.href));
    }
  } else {
    add('info', 'no_canonical', M().noCanonical);
  }
  if (!head.title) add('warn', 'no_title', M().noTitle);
  if (!head.description) add('warn', 'no_description', M().noDescription);
  const og = head.og;
  const missingOg = (['title', 'description', 'image'] as const).filter((k) => !og[k]);
  if (missingOg.length > 0) {
    add('warn', 'og_missing', M().ogMissing(missingOg.map((k) => `og:${k}`).join(', ')));
  }
  if (head.textLength < THIN_TEXT_CHARS && head.scriptCount > 0) {
    add('warn', 'thin_html',
      M().thinHtml(head.textLength));
  }
  if (!head.lang) add('info', 'no_lang', M().noLang);
  if (!head.naverSiteVerification) {
    add('info', 'no_site_verification',
      M().noSiteVerification);
  }
}
