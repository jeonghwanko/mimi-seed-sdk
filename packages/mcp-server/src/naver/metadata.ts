// ─── HTML head 추출 (의존성 없는 선형 토크나이저) ───

export interface PageHead {
  title?: string;
  description?: string;
  canonical?: string;
  /** `<base href>` — 상대 canonical 을 풀 때 쓴다. */
  base?: string;
  lang?: string;
  og: { title?: string; description?: string; image?: string; url?: string };
  /** `<meta name="robots">` 와 `<meta name="yeti">` 의 지시어(소문자). */
  robots: string[];
  naverSiteVerification: boolean;
  /** script/style 을 뺀 원본 HTML 의 보이는 글자 수. */
  textLength: number;
  scriptCount: number;
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function codePoint(value: number, raw: string): string {
  return Number.isInteger(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : raw;
}

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]{1,8}|#\d{1,10}|[a-z]{2,6});/gi, (raw, body: string) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      return codePoint(parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10), raw);
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? raw;
  });
}

const isSpace = (c: string | undefined) => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f';

/** 속성 문자열 파서. HTML 처럼 같은 이름은 **처음 것**이 이긴다. */
export function parseAttrs(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  const n = src.length;
  let i = 0;
  while (i < n) {
    while (i < n && (isSpace(src[i]) || src[i] === '/')) i++;
    const nameStart = i;
    while (i < n && !isSpace(src[i]) && src[i] !== '=' && src[i] !== '/') i++;
    if (i === nameStart) {
      i++;
      continue;
    }
    const name = src.slice(nameStart, i).toLowerCase();
    let j = i;
    while (j < n && isSpace(src[j])) j++;
    let value = '';
    if (src[j] === '=') {
      j++;
      while (j < n && isSpace(src[j])) j++;
      const quote = src[j];
      if (quote === '"' || quote === "'") {
        const end = src.indexOf(quote, j + 1);
        value = src.slice(j + 1, end === -1 ? n : end);
        i = end === -1 ? n : end + 1;
      } else {
        const start = j;
        while (j < n && !isSpace(src[j])) j++;
        value = src.slice(start, j);
        i = j;
      }
    }
    if (!(name in out)) out[name] = decodeEntities(value);
  }
  return out;
}

interface Tag {
  name: string;
  attrs: Record<string, string>;
}

/** 내용을 태그로 해석하지 않는 요소 — 닫는 태그까지 통째로 건너뛴다. */
const RAW_TEXT = new Set(['script', 'style', 'noscript', 'template', 'textarea', 'title']);

/**
 * 한 번 훑는 토크나이저. 모든 탐색은 앞으로만 가는 indexOf 라 입력 길이에 선형이다.
 * 주석·script 는 등장 순서대로 건너뛰므로, script 안의 `<!--` 가 뒤쪽 진짜 메타를 삼키지 않는다.
 */
function tokenize(html: string): { tags: Tag[]; title?: string; bodyText: string[]; allText: string[]; scriptCount: number } {
  const lower = html.toLowerCase();
  const tags: Tag[] = [];
  const allText: string[] = [];
  const bodyText: string[] = [];
  let inBody = false;
  let title: string | undefined;
  let scriptCount = 0;
  const n = html.length;
  let i = 0;
  const pushText = (t: string) => {
    allText.push(t);
    if (inBody) bodyText.push(t);
  };

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      pushText(html.slice(i));
      break;
    }
    if (lt > i) pushText(html.slice(i, lt));

    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    const head = /^<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(lt, lt + 64));
    if (!head) {
      if (html[lt + 1] === '!' || html[lt + 1] === '?') {
        const end = html.indexOf('>', lt);
        i = end === -1 ? n : end + 1;
      } else {
        pushText('<');
        i = lt + 1;
      }
      continue;
    }

    // 태그 끝: 따옴표 밖의 첫 `>`. 따옴표는 `=` 바로 뒤에서만 값의 시작이다.
    let j = lt + head[0].length;
    let quote: string | null = null;
    let prev = '';
    while (j < n) {
      const c = html[j];
      if (quote) {
        if (c === quote) quote = null;
      } else if ((c === '"' || c === "'") && prev === '=') {
        quote = c;
      } else if (c === '>') {
        break;
      }
      if (!isSpace(c)) prev = c;
      j++;
    }
    if (j >= n) break; // 닫히지 않은 태그 — 나머지는 해석하지 않는다

    const name = head[2].toLowerCase();
    const closing = head[1] === '/';
    i = j + 1;
    if (closing) continue;
    tags.push({ name, attrs: parseAttrs(html.slice(lt + head[0].length, j)) });
    if (name === 'body') inBody = true;
    if (RAW_TEXT.has(name)) {
      if (name === 'script') scriptCount++;
      const close = lower.indexOf("</" + name, i);
      const end = close === -1 ? n : close;
      if (name === 'title' && title === undefined) title = html.slice(i, end);
      i = end;
    }
  }
  return { tags, title, bodyText, allText, scriptCount };
}

function splitDirectives(content: string): string[] {
  return content.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
}

export function parseHead(html: string): PageHead {
  const { tags, title, bodyText, allText, scriptCount } = tokenize(html);
  const head: PageHead = { og: {}, robots: [], naverSiteVerification: false, textLength: 0, scriptCount };
  const set = <K extends 'description' | 'canonical' | 'base' | 'lang'>(key: K, value: string | undefined) => {
    if (head[key] === undefined && value) head[key] = value;
  };
  const setOg = (key: keyof PageHead['og'], value: string) => {
    if (head.og[key] === undefined && value) head.og[key] = value;
  };

  if (title !== undefined) head.title = decodeEntities(title).replace(/\s+/g, ' ').trim() || undefined;

  for (const { name, attrs } of tags) {
    if (name === 'html') set('lang', attrs.lang?.trim());
    else if (name === 'base') set('base', attrs.href?.trim());
    else if (name === 'link') {
      if (attrs.rel?.toLowerCase().split(/\s+/).includes('canonical')) set('canonical', attrs.href?.trim());
    } else if (name === 'meta' && attrs.content !== undefined) {
      const content = attrs.content.trim();
      // `<meta name="description" property="og:description" content="…">` 처럼 한 태그가 둘 다일 수 있다.
      for (const key of new Set([attrs.name, attrs.property].filter(Boolean).map((k) => k.toLowerCase()))) {
        if (key === 'description') set('description', content);
        else if (key === 'robots' || key === 'yeti') head.robots.push(...splitDirectives(content));
        else if (key === 'naver-site-verification') head.naverSiteVerification ||= content.length > 0;
        else if (key === 'og:title') setOg('title', content);
        else if (key === 'og:description') setOg('description', content);
        else if (key === 'og:image') setOg('image', content);
        else if (key === 'og:url') setOg('url', content);
      }
    }
  }

  const text = (tags.some((t) => t.name === 'body') ? bodyText : allText).join(' ');
  head.textLength = decodeEntities(text).replace(/\s+/g, ' ').trim().length;
  return head;
}

/** 값이 있는 지시어(`max-snippet: 50`)의 이름 — `googlebot: noindex` 의 UA 접두어와 구분한다. */
const VALUE_DIRECTIVES = new Set(['unavailable_after', 'max-snippet', 'max-image-preview', 'max-video-preview']);

export interface XRobots {
  /** 이 크롤러에 확실히 적용되는 지시어. */
  applies: string[];
  /**
   * 다른 봇 접두어(`googlebot: …`) 뒤에 콤마로 이어진 지시어. 같은 헤더의 연속이면 그 봇 전용이지만,
   * 헤더가 여러 개면 fetch 가 `, ` 로 합쳐 버려 **접두어 없는 별도 헤더**였을 수도 있다 — 구분할 수 없다.
   */
  ambiguous: string[];
}

/**
 * `X-Robots-Tag` 에서 이 크롤러에 적용되는 지시어를 뽑는다.
 * UA 접두어가 없는 지시어는 모두에게, `yeti: …` 는 Yeti 에게, `googlebot: …` 은 건너뛴다.
 */
export function xRobotsDirectives(header: string | null, crawler = 'yeti'): XRobots {
  const out: XRobots = { applies: [], ambiguous: [] };
  if (!header) return out;
  let scope: string | null = null;
  for (const part of header.split(',')) {
    let directive = part.trim();
    const scoped = /^([a-z0-9_-]+)\s*:\s*(.*)$/i.exec(directive);
    let explicit = false;
    if (scoped && !VALUE_DIRECTIVES.has(scoped[1].toLowerCase())) {
      scope = scoped[1].toLowerCase();
      directive = scoped[2].trim();
      explicit = true;
    }
    if (!directive) continue;
    const d = directive.toLowerCase();
    if (scope === null || scope === crawler) out.applies.push(d);
    else if (!explicit) out.ambiguous.push(d);
  }
  return out;
}

/** HTTP `Link: <…>; rel="canonical"` 헤더의 대상. */
export function linkHeaderCanonical(header: string | null): string | undefined {
  if (!header) return undefined;
  for (const m of header.matchAll(/<([^>]*)>([^,<]*)/g)) {
    if (/\brel\s*=\s*"?[^";,]*\bcanonical\b/i.test(m[2])) return m[1].trim();
  }
  return undefined;
}
