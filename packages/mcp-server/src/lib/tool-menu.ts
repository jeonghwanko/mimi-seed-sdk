import { domainServer, type ToolManifest } from './package-root.js';
import type { ToolsetSelection } from './toolsets.js';

export const TOOL_MENU_URI = 'mimi-seed://tools/menu';
export const TOOL_SELECTION_URI = `${TOOL_MENU_URI}/{areas*}`;

export type MenuLanguage = 'ko' | 'en';
export interface ToolMenuArea {
  id: string;
  label: string;
  tools: string[];
}

const menuOrder = [
  'ga4', 'bigquery', 'playstore', 'appstore', 'onestore', 'video', 'youtube', 'firebase', 'googleads',
  'admob', 'drive', 'gsc', 'naver', 'market', 'instagram', 'threads', 'facebook', 'tiktok', 'crosspost', 'social',
  'ci', 'jenkins', 'checks', 'android', 'iam', 'billing', 'ai', 'auth',
];

const labels: Record<string, Record<MenuLanguage, string>> = {
  ga4: { ko: 'GA4', en: 'GA4' },
  playstore: { ko: 'Mobile Store · Google Play', en: 'Mobile Store · Google Play' },
  appstore: { ko: 'Mobile Store · Apple App Store', en: 'Mobile Store · Apple App Store' },
  onestore: { ko: 'Mobile Store · 원스토어', en: 'Mobile Store · ONE store' },
  video: { ko: 'YouTube · 영상 제작', en: 'YouTube · Video production' },
  youtube: { ko: 'YouTube · 업로드·채널 운영', en: 'YouTube · Upload and channel management' },
  naver: { ko: '네이버 서치어드바이저', en: 'Naver Search Advisor' },
  market: { ko: 'Mobile Store · 경쟁 앱 관찰 (App Store 공개 데이터)', en: 'Mobile Store · Competitor apps (App Store public data)' },
  crosspost: { ko: '소셜 통합 게시', en: 'Cross-post to several social platforms' },
  social: { ko: '소셜 연결·진단', en: 'Social connections and diagnostics' },
  checks: { ko: '출시 상태·제출 전 점검', en: 'Release status and submission checks' },
  android: { ko: 'Android 서명', en: 'Android signing' },
  ai: { ko: 'AI 초안 · 릴리스 노트 / 리뷰 답변', en: 'AI drafts · Release notes and review replies' },
  auth: { ko: '계정 연결·진단', en: 'Account connections and diagnostics' },
};

export function buildToolMenu(
  manifest: ToolManifest,
  selection: ToolsetSelection,
  lang: MenuLanguage,
): ToolMenuArea[] {
  const toolsByArea = new Map<string, string[]>();
  for (const [owner, domain] of Object.entries(manifest.domains)) {
    for (const name of domain.tools) {
      if (!selection.isToolEnabled(name) || Object.hasOwn(manifest.deprecated ?? {}, name)) continue;
      // 영상 제작 쪽에 등록된 YouTube 업로드 도구도 메뉴에서는 채널 운영에 넣는다.
      const area = owner === 'video' && name.startsWith('youtube_') ? 'youtube' : owner;
      const areas = new Set([area, ...(manifest.alsoInToolsets?.[name] ?? [])]);
      for (const id of areas) {
        const tools = toolsByArea.get(id) ?? [];
        tools.push(name);
        toolsByArea.set(id, tools);
      }
    }
  }
  const ids = new Set([...menuOrder, ...Object.keys(manifest.domains)]);
  return [...ids].flatMap((id) => {
    const tools = toolsByArea.get(id);
    const domain = manifest.domains[id];
    return tools && domain ? [{ id, label: labels[id]?.[lang] ?? domain.label, tools }] : [];
  });
}

/**
 * 이 매니페스트 뷰에 소셜 서버 도메인이 하나도 없으면(= 메인 서버) 메뉴 끝에서 소셜 서버를 가리킨다.
 * 메인 서버만 등록한 사용자는 게시 도구를 찾다 메뉴에서 막힌다 — 어디 있는지 메뉴가 말해야 한다.
 */
export function lacksSocialServer(manifest: ToolManifest): boolean {
  return !Object.values(manifest.domains).some((domain) => domainServer(domain) === 'social');
}

const socialServerNote: Record<MenuLanguage, string> = {
  ko: 'Facebook · Instagram · Threads · TikTok 게시는 별도 MCP 서버(mimi-seed-social)에 있습니다. 등록: claude mcp add mimi-seed-social -s user -- npx -y @yoonion/mimi-seed-mcp@latest mimi-seed-social-mcp',
  en: 'Facebook · Instagram · Threads · TikTok posting lives on a separate MCP server (mimi-seed-social). Register it with: claude mcp add mimi-seed-social -s user -- npx -y @yoonion/mimi-seed-mcp@latest mimi-seed-social-mcp',
};

export function formatToolMenu(
  menu: readonly ToolMenuArea[],
  lang: MenuLanguage,
  options: { pointToSocialServer?: boolean } = {},
): string {
  const question = lang === 'ko'
    ? '이번에 사용할 서비스를 골라주세요. 여러 개를 선택할 수 있습니다.'
    : 'Which services would you like to use? You can choose more than one.';
  const lines = [question, '', ...menu.map(({ id, label }, index) => `${index + 1}. ${label} (${id})`)];
  if (options.pointToSocialServer) lines.push('', socialServerNote[lang]);
  return lines.join('\n');
}

export function selectToolMenu(menu: readonly ToolMenuArea[], input: string) {
  const entries = input.split(',').map((value) => value.trim().toLowerCase());
  const areas = entries.map((entry) =>
    /^\d+$/.test(entry)
      ? menu[Number(entry) - 1]
      : menu.find(({ id, label }) => id === entry || label.toLowerCase() === entry));
  if (areas.some((area) => area === undefined)) return null;
  const selected = [...new Set(areas.filter((area) => area !== undefined))];
  return {
    areas: selected.map(({ id, label }) => ({ id, label })),
    tools: [...new Set(selected.flatMap(({ tools }) => tools))],
  };
}
