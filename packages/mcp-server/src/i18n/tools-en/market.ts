/** market 도구 · 파라미터 설명의 영어 — 키는 한국어 원문 (lib/tool-text.ts). 원문을 고치면 키도 고친다. */
export default {
  '스토어 국가 코드, 소문자 두 글자 (예: us, kr, jp). 기본 us':
    'Store country code, two lowercase letters (e.g. us, kr, jp). Default us',
  'App Store 숫자 앱 ID — apps.apple.com/…/id<숫자> 의 숫자':
    'Numeric App Store app ID — the digits in apps.apple.com/…/id<digits>',
  '키워드로 App Store 공개 검색 — 경쟁 앱 후보의 앱 ID·번들 ID·평점·평점 수·가격·장르를 찾는다 (iTunes Search API). 인증 불필요, iOS 공개 데이터만. 다운로드·매출은 공개 데이터가 아니라 볼 수 없다.':
    'Public App Store keyword search — finds candidate competitor apps with app ID, bundle ID, rating, rating count, price, and genre (iTunes Search API). No authentication required, iOS public data only. Downloads and revenue are not public and cannot be seen.',
  '검색어 (앱 이름, 카테고리 키워드 등)':
    'Search term (app name, category keyword, etc.)',
  '결과 수 (1–50, 기본 10)':
    'Number of results (1–50, default 10)',
  '남의 앱을 포함해 App Store 앱 1개의 공개 정보 조회 — 현재 버전·버전 출시일·릴리스 노트·가격·평균 평점·평점 수(전체/현재 버전)·장르·연령 등급·용량·최소 iOS·스크린샷 수·설명. appId 또는 bundleId 중 하나. 인증 불필요, iOS 공개 데이터만. 내 앱의 메타데이터 편집은 appstore_* 도구를 쓴다.':
    "Look up the public information of one App Store app, including other developers' apps — current version, version release date, release notes, price, average rating, rating count (all / current version), genre, age rating, size, minimum iOS, screenshot count, description. Pass appId or bundleId. No authentication required, iOS public data only. To edit your own app's metadata, use the appstore_* tools.",
  '번들 ID (예: com.example.app) — appId 대신':
    'Bundle ID (e.g. com.example.app) — instead of appId',
  '남의 앱을 포함해 App Store 앱의 최근 공개 리뷰 (고객 리뷰 RSS) — 최신순, 페이지당 최대 50개, 최대 10페이지(최근 500개)까지. 국가별로 따로 모인다. lastPage 로 남은 페이지를 안다. 인증 불필요, iOS 공개 데이터만. 내 앱 리뷰에 답글을 달려면 appstore_list_reviews / appstore_reply_review 를 쓴다.':
    "Recent public reviews of an App Store app, including other developers' apps (customer reviews RSS) — newest first, up to 50 per page, up to 10 pages (the latest 500). Reviews are collected per country. lastPage tells how many pages remain. No authentication required, iOS public data only. To reply to reviews of your own app, use appstore_list_reviews / appstore_reply_review.",
  '페이지 (1–10, 기본 1)':
    'Page (1–10, default 1)',
  '경쟁 앱의 변화 감지 — 지금의 공개 정보를 로컬 기준점(~/.mimi-seed/market-watch/)과 비교해 바뀐 필드(버전·릴리스 노트·가격·평점·평점 수·설명·스크린샷 수 등)와 기준점 이후 새 리뷰를 돌려준다. save: true 일 때만 지금 상태를 새 기준점으로 저장한다 — 기본(false)은 비교만 하고 기준점을 건드리지 않으니, 결과를 확인한 뒤 save: true 로 한 번 더 부른다. 첫 실행은 기준점이 없어 변화가 비어 있다. 인증 불필요, iOS 공개 데이터만.':
    'Detect changes in a competitor app — compares its current public information with a local baseline (~/.mimi-seed/market-watch/) and returns the fields that changed (version, release notes, price, rating, rating count, description, screenshot count, etc.) and the reviews posted since the baseline. Only save: true stores the current state as the new baseline — the default (false) only compares and leaves the baseline untouched, so after reading the result, call again with save: true. The first run has no baseline, so changes are empty. No authentication required, iOS public data only.',
  'true 면 지금 상태를 새 기준점으로 저장 (기본 false = 비교만)':
    'If true, store the current state as the new baseline (default false = compare only)',
} satisfies Record<string, string>;
