/** facebook 도구 · 파라미터 설명의 영어 — 키는 한국어 원문 (lib/tool-text.ts). 원문을 고치면 키도 고친다. */
export default {
  'Facebook 페이지 토큰을 ~/.mimi-seed/facebook.json (mode 0600)에 저장합니다. 보통은 mimi-seed auth facebook (내 Meta 앱 로그인)을 쓰고, 이 도구는 토큰을 이미 가진 경우에만 씁니다. pageAccessToken: Page 토큰 또는 User 토큰 (EAA...). User 토큰이면 /me/accounts 의 Page 토큰으로 바꿔 저장합니다. pageId 미입력 시 페이지가 하나면 자동 선택합니다. 내 Meta 앱이 저장돼 있으면 debug_token 으로 실제 유효성과 만료일을 확인해 기록합니다. profile 지정 시 ~/.mimi-seed/social-profiles/<profile>.json에 저장합니다.':
    'Saves a Facebook Page token to ~/.mimi-seed/facebook.json (mode 0600). Normally use mimi-seed auth facebook (sign in with your own Meta app); use this tool only when you already have a token. pageAccessToken: a Page token or a User token (EAA...). A User token is exchanged for the Page token from /me/accounts before saving. When pageId is omitted and there is one Page, it is picked automatically. When your Meta app is saved, debug_token checks the real validity and expiry, which are recorded. When profile is given, saves to ~/.mimi-seed/social-profiles/<profile>.json.',
  'Facebook Page 토큰 또는 User 토큰 (EAA...)':
    'Facebook Page token or User token (EAA...)',
  'Facebook Page ID (생략 시 페이지가 하나면 자동 선택)':
    'Facebook Page ID (picked automatically when omitted and there is one Page)',
  '저장/사용할 소셜 프로필 ID. 생략 시 .mimi-seed.json의 socialProfiles.facebook, 없으면 기존 기본 설정':
    'Social profile ID to save/use. When omitted, uses socialProfiles.facebook from .mimi-seed.json, otherwise the existing default config',
  'User Access Token으로 접근 가능한 Facebook 페이지 목록(이름·ID·카테고리)을 조회합니다.':
    'Lists the Facebook Pages (name, ID, category) accessible with a User Access Token.',
  'Facebook 페이지 정보 조회 + 저장된 토큰 유효성 검증.':
    'Get Facebook Page info + verify the saved token.',
  '단일 이미지를 Facebook 페이지에 게시합니다. imageUrl은 public URL이어야 합니다.':
    'Posts a single image to a Facebook Page. imageUrl must be a public URL.',
  '게시글 본문':
    'Post body text',
  '여러 이미지를 하나의 게시물로 Facebook 페이지에 게시합니다. 2~10장. 모든 이미지는 public URL이어야 합니다. 각 이미지를 unpublished photo로 업로드한 뒤 하나의 feed 게시물로 묶습니다.':
    'Posts multiple images to a Facebook Page as a single post. 2-10 images. All images must be public URLs. Uploads each image as an unpublished photo, then bundles them into one feed post.',
  '현재 저장된 Facebook 페이지 설정을 확인합니다.':
    'Shows the currently saved Facebook Page config.',
} satisfies Record<string, string>;
