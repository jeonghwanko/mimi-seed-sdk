import { readFileSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { catalog } from './lang.js';

export const RELEASE_MANIFEST_RELATIVE_PATH = path.join('docs', 'releases.json');

const M = catalog({
  invalid: (version: string, platform: string) => `docs/releases.json의 versions[${JSON.stringify(version)}]에서 ${platform} 공지와 stores.${platform}의 대상, locale, versionCode, images를 확인하세요.`,
  mismatch: '요청 빌드 번호와 docs/releases.json의 versionCode가 다릅니다.',
}, {
  invalid: (version: string, platform: string) => `Check the ${platform} notes and stores.${platform} target, locale, versionCode and images in docs/releases.json versions[${JSON.stringify(version)}].`,
  mismatch: 'Requested build differs from versionCode in docs/releases.json.',
});

export interface ReleaseAssets {
  platform: 'android' | 'ios';
  version: string;
  versionCode: number;
  target: string;
  locale: string;
  notes?: string;
  images: { type: string; file: string }[];
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Read a single explicit version. Never guess the latest version, app or locale.
export function readReleaseAssets(platform: ReleaseAssets['platform'], version: string, requested?: number): ReleaseAssets {
  const invalid = () => new Error(M().invalid(version, platform));
  let doc: unknown;
  try {
    if (!lstatSync('docs').isDirectory() || !lstatSync(RELEASE_MANIFEST_RELATIVE_PATH).isFile()) throw invalid();
    doc = JSON.parse(readFileSync(RELEASE_MANIFEST_RELATIVE_PATH, 'utf8'));
  } catch { throw invalid(); }
  if (!/^\d+(?:\.\d+){0,3}$/.test(version) || !object(doc) || !object(doc.versions)) throw invalid();
  const entry = doc.versions[version];
  if (!object(entry) || !object(entry.stores)) throw invalid();
  const store = entry.stores[platform];
  if (!object(store)) throw invalid();
  const android = platform === 'android';
  const target = android ? store.packageName : store.appId;
  const { locale, versionCode, images = [] } = store;
  const notes = entry[platform];
  if (typeof target !== 'string' || !(android ? /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/ : /^[1-9]\d*$/).test(target) ||
      typeof locale !== 'string' || !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale) ||
      typeof versionCode !== 'number' || !Number.isInteger(versionCode) || versionCode < 1 || versionCode > 2_100_000_000 ||
      (notes !== undefined && (typeof notes !== 'string' || !notes.trim() || notes.length > (android ? 500 : 4000))) ||
      !Array.isArray(images) || (!notes && !images.length)) throw invalid();
  if (requested !== undefined && requested !== versionCode) throw new Error(M().mismatch);
  const seen = new Set<string>();
  return { platform, version, versionCode, target, locale, notes, images: images.map((item: unknown) => {
    if (!object(item) || typeof item.type !== 'string' || typeof item.file !== 'string' ||
        !/^[A-Za-z0-9_]+$/.test(item.type) || !/\.(png|jpe?g)$/i.test(item.file) ||
        path.isAbsolute(item.file) || item.file.split(/[\\/]/).includes('..') || seen.has(item.file)) throw invalid();
    seen.add(item.file);
    return { type: item.type, file: item.file };
  }) };
}
