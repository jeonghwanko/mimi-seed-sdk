import type { ToolRegistrar } from '../lib/tool-registrar.js';
import { z } from 'zod';
import * as market from '../market/tools.js';
import { iosBundleId } from '../lib/package-name.js';
import { jsonResult } from '../lib/mcp-response.js';

// 공개 inputSchema 의 pattern 이 대소문자를 모두 받아야 한다 — 클라이언트가 스키마로 먼저 검사하면
// 소문자 pattern 은 toLowerCase 가 돌기 전에 'KR' 을 거절한다. 검사 뒤에 소문자로 바꾼다.
const country = z
  .string()
  .trim()
  .regex(market.COUNTRY_INPUT_RE)
  .toLowerCase()
  .default('us')
  .describe('스토어 국가 코드, 두 글자 (예: us, kr, jp — 대소문자 무관). 기본 us');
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

  const watchParams = {
    appId: appId.optional(),
    bundleId: iosBundleId.optional().describe('번들 ID (예: com.example.app) — appId 대신'),
    country,
  };
  const watch = async (args: { appId?: string; bundleId?: string; country: string }, save: boolean) => {
    const r = await market.watchApp({ appId: args.appId, bundleId: args.bundleId, country: args.country, save });
    // 설명 전문은 길다 — 변화는 changes 의 description 항목이 알려 준다.
    const { description: _omit, ...current } = r.current;
    return jsonResult({ ...r, current });
  };

  // 비교와 저장을 도구로 나눈다 — 한 도구에 save 플래그를 두면 비교만 하는 호출까지 쓰기 도구로 표시돼,
  // 읽기 전용 도구를 자동 허용하는 클라이언트가 확인할 때마다 승인을 묻는다.
  server.tool(
    'market_watch_app',
    '경쟁 앱의 변화 감지 (읽기 전용) — 지금의 공개 정보를 로컬 기준점(~/.mimi-seed/market-watch/)과 비교해 바뀐 필드(버전·릴리스 노트·가격·평점·평점 수·설명·스크린샷 수 등)와 기준점 이후 새 리뷰를 돌려준다. 기준점은 건드리지 않는다 — 결과를 확인한 뒤 market_save_baseline 으로 저장한다. 기준점이 없으면 변화가 비어 있다. 인증 불필요, iOS 공개 데이터만.',
    watchParams,
    async (args) => watch(args, false),
  );

  server.tool(
    'market_save_baseline',
    '경쟁 앱의 지금 공개 정보와 최신 리뷰 위치를 로컬 기준점(~/.mimi-seed/market-watch/<country>-<appId>.json)으로 저장한다 — 다음 market_watch_app 은 여기서부터 비교한다. 저장 직전의 변화와 새 리뷰도 함께 돌려주니 그것까지 확인한다. 로컬 파일만 쓰고 스토어에는 아무것도 보내지 않는다. 인증 불필요, iOS 공개 데이터만.',
    watchParams,
    async (args) => watch(args, true),
  );
}
