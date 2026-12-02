import type { ToolRegistrar } from '../lib/tool-registrar.js';
import { z } from 'zod';
import * as market from '../market/tools.js';
import { iosBundleId } from '../lib/package-name.js';
import { jsonResult } from '../lib/mcp-response.js';

const country = z
  .string()
  .trim()
  .toLowerCase()
  .regex(market.COUNTRY_RE)
  .default('us')
  .describe('스토어 국가 코드, 소문자 두 글자 (예: us, kr, jp). 기본 us');
const appId = z.string().regex(market.APP_ID_RE).describe('App Store 숫자 앱 ID — apps.apple.com/…/id<숫자> 의 숫자');

export function registerMarketTools(server: ToolRegistrar) {
  server.tool(
    'market_search_apps',
    '키워드로 App Store 공개 검색 — 경쟁 앱 후보의 앱 ID·번들 ID·평점·평점 수·가격·장르를 찾는다 (iTunes Search API). 인증 불필요, iOS 공개 데이터만. 다운로드·매출은 공개 데이터가 아니라 볼 수 없다.',
    {
      term: z.string().min(1).max(200).describe('검색어 (앱 이름, 카테고리 키워드 등)'),
      country,
      limit: z.number().int().min(1).max(market.SEARCH_MAX_LIMIT).default(10).describe('결과 수 (1–50, 기본 10)'),
    },
    async ({ term, country: cc, limit }) => jsonResult(await market.searchApps({ term, country: cc, limit })),
  );

  server.tool(
    'market_lookup_app',
    '남의 앱을 포함해 App Store 앱 1개의 공개 정보 조회 — 현재 버전·버전 출시일·릴리스 노트·가격·평균 평점·평점 수(전체/현재 버전)·장르·연령 등급·용량·최소 iOS·스크린샷 수·설명. appId 또는 bundleId 중 하나. 인증 불필요, iOS 공개 데이터만. 내 앱의 메타데이터 편집은 appstore_* 도구를 쓴다.',
    {
      appId: appId.optional(),
      bundleId: iosBundleId.optional().describe('번들 ID (예: com.example.app) — appId 대신'),
      country,
    },
    async (args) => jsonResult(await market.lookupApp({ appId: args.appId, bundleId: args.bundleId, country: args.country })),
  );

  server.tool(
    'market_list_reviews',
    '남의 앱을 포함해 App Store 앱의 최근 공개 리뷰 (고객 리뷰 RSS) — 최신순, 페이지당 최대 50개, 최대 10페이지(최근 500개)까지. 국가별로 따로 모인다. lastPage 로 남은 페이지를 안다. 인증 불필요, iOS 공개 데이터만. 내 앱 리뷰에 답글을 달려면 appstore_list_reviews / appstore_reply_review 를 쓴다.',
    {
      appId,
      country,
      page: z.number().int().min(1).max(market.REVIEW_MAX_PAGE).default(1).describe('페이지 (1–10, 기본 1)'),
    },
    async (args) => jsonResult(await market.listReviews({ appId: args.appId, country: args.country, page: args.page })),
  );

  server.tool(
    'market_watch_app',
    '경쟁 앱의 변화 감지 — 지금의 공개 정보를 로컬 기준점(~/.mimi-seed/market-watch/)과 비교해 바뀐 필드(버전·릴리스 노트·가격·평점·평점 수·설명·스크린샷 수 등)와 기준점 이후 새 리뷰를 돌려준다. save: true 일 때만 지금 상태를 새 기준점으로 저장한다 — 기본(false)은 비교만 하고 기준점을 건드리지 않으니, 결과를 확인한 뒤 save: true 로 한 번 더 부른다. 첫 실행은 기준점이 없어 변화가 비어 있다. 인증 불필요, iOS 공개 데이터만.',
    {
      appId: appId.optional(),
      bundleId: iosBundleId.optional().describe('번들 ID (예: com.example.app) — appId 대신'),
      country,
      save: z.boolean().default(false).describe('true 면 지금 상태를 새 기준점으로 저장 (기본 false = 비교만)'),
    },
    async (args) => {
      const r = await market.watchApp({ appId: args.appId, bundleId: args.bundleId, country: args.country, save: args.save });
      // 설명 전문은 길다 — 변화는 changes 의 description 항목이 알려 준다.
      const { description: _omit, ...current } = r.current;
      return jsonResult({ ...r, current });
    },
  );
}
