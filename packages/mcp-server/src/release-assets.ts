import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { catalog } from '#core/lang.js';
import { readReleaseAssets, type ReleaseAssets } from '#core/release-assets.js';
import { getServiceAccountClient } from './auth/playstore-auth.js';
import { withEdit, publisher } from './playstore/edits.js';
import { updateReleaseNotesInEdit } from './playstore/releases.js';
import { uploadImageInEdit, type PlayImageType } from './playstore/images.js';
import { selectEditableAppStoreVersion, resolveAppStoreVersionBuild } from './appstore/release-target.js';
import { getVersionLocalizations, updateVersionLocalization } from './appstore/versions.js';
import { listScreenshotSets, uploadScreenshot } from './appstore/screenshots.js';
import { checkPlayStoreRisksInEdit, findPlayTargetReleases } from './checks/playstore-risks.js';
import { checkAppStoreVersionRisks } from './checks/appstore-risks.js';
import { blocksReleaseSubmission, type SubmissionRisk } from './checks/release-readiness.js';
import { APPSTORE_SPECS, PLAYSTORE_SPECS, validateAppStoreScreenshots, validatePlayStoreScreenshots } from './checks/screenshots.js';
import { resolveInsideDir } from './lib/path-containment.js';

const M = catalog({
  usage: 'mimi-seed deploy --platform android|ios --skip-build --release <version> 으로 먼저 점검하세요.',
  invalid: '대상 스토어, 편집 가능한 앱 버전, 연결된 빌드 번호 또는 로캘을 확인하세요.',
  auth: 'Play 서비스 계정이 필요합니다. mimi-seed setup --only playstore',
  changed: '검토한 내용과 다릅니다. 다시 점검하세요.',
  image: '지원되지 않거나 중복된 스토어 이미지',
  blocked: '스토어 점검 실패',
  shared: 'Play 이미지는 내부 테스트 전용이 아닙니다. 앱의 스토어 등록정보에 추가됩니다.',
  ios: 'App Store 버전의 새로운 기능과 스크린샷입니다. TestFlight 테스터 공지와 별개입니다.',
  review: 'Play Console에서 심사 전송이 필요합니다.',
  applied: '스토어 자료 반영 요청 완료. 정식 출시나 심사 제출은 하지 않았습니다.',
  partial: '일부 반영됐을 수 있습니다. 다시 실행하기 전에 스토어를 확인하세요.',
}, {
  usage: 'Preview first with mimi-seed deploy --platform android|ios --skip-build --release <version>.',
  invalid: 'Check store target, editable version, attached build number and locale.',
  auth: 'Play service account required. Run mimi-seed setup --only playstore',
  changed: 'Reviewed content has changed. Preview again.',
  image: 'Unsupported or duplicate store image',
  blocked: 'Store checks failed',
  shared: 'Play images affect the shared app listing, including outside internal testing.',
  ios: 'These are App Store version notes and screenshots, separate from TestFlight tester notes.',
  review: 'Send changes for review in Play Console.',
  applied: 'Store asset requests completed. No promotion or App Review submission.',
  partial: 'Some updates may have succeeded. Check the store before retrying.',
});

const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

function check(risks: SubmissionRisk[]) {
  const blocked = risks.filter(blocksReleaseSubmission);
  if (blocked.length) throw new Error(M().blocked + ' ' + blocked.map(r => r.code).join(', '));
}

function stageImages(assets: ReleaseAssets, dir: string) {
  const play = assets.platform === 'android';
  const names = new Set<string>();
  return assets.images.map(({ type, file }) => {
    const source = resolveInsideDir(process.cwd(), path.resolve(file), { label: type, extensions: ['.png', '.jpg', '.jpeg'] });
    const name = path.basename(source);
    if (names.has(name) || !Object.hasOwn(play ? PLAYSTORE_SPECS : APPSTORE_SPECS, type) ||
        type === 'APP_DESKTOP' || fs.statSync(source).size > 50 * 1024 * 1024) {
      throw new Error(M().image + ' ' + JSON.stringify(file));
    }
    names.add(name);
    // Upload exactly the bytes reviewed, even if the project changes during the API checks.
    const snapshot = path.join(dir, name);
    fs.copyFileSync(source, snapshot, fs.constants.COPYFILE_EXCL);
    const [result] = play ? validatePlayStoreScreenshots([snapshot], type) : validateAppStoreScreenshots([snapshot], type);
    if (!result.valid) throw new Error(JSON.stringify(file) + ' ' + result.issues.join(', '));
    return { type, file, snapshot, sha256: sha(fs.readFileSync(snapshot)) };
  });
}

type Images = ReturnType<typeof stageImages>;

function approve(assets: ReleaseAssets, images: Images, current: unknown, approval?: string) {
  const plan = { ...assets, images: images.map(({ type, file, sha256 }) => ({ type, file, sha256 })), current };
  const digest = sha(JSON.stringify(plan));
  if (approval) {
    if (approval !== digest) throw new Error(M().changed);
    return;
  }
  console.log(JSON.stringify(plan, null, 2));
  console.log(`mimi-seed deploy --platform ${assets.platform} --skip-build --release ${assets.version} --apply-assets ${digest} --yes`);
}

async function playAssets(assets: ReleaseAssets, images: Images, approval?: string) {
  const { target: packageName, locale, notes } = assets;
  const auth = getServiceAccountClient(packageName);
  if (!auth) throw new Error(M().auth);
  const target = { track: 'internal', versionCode: String(assets.versionCode) };
  if (images.length) console.log(M().shared);
  await withEdit(auth, packageName, async editId => {
    const edits = publisher().edits;
    const tracks = (await edits.tracks.list({ auth, packageName, editId })).data.tracks ?? [];
    check(await checkPlayStoreRisksInEdit(auth, packageName, editId, locale, target, tracks));
    const [release] = findPlayTargetReleases(tracks, target);
    if (!release) throw new Error(M().invalid);
    const existing: Record<string, string[]> = {};
    for (const imageType of new Set(images.map(image => image.type))) {
      const result = await edits.images.list({ auth, packageName, editId, language: locale, imageType });
      const hashes = (result.data.images ?? []).map(i => i.sha256 ?? i.id ?? '');
      existing[imageType] = hashes;
      if (images.some(i => i.type === imageType && hashes.includes(i.sha256))) throw new Error(M().image);
    }
    approve(assets, images, { track: target.track, versionCodes: release.versionCodes,
      notes: release.releaseNotes?.find(n => n.language === locale)?.text, existing }, approval);
    if (!approval) return;
    if (notes) await updateReleaseNotesInEdit(auth, packageName, editId, target.track, target.versionCode, locale, notes);
    for (const image of images) {
      await uploadImageInEdit(auth, packageName, editId, locale, image.type as PlayImageType, image.snapshot);
    }
  }, !!approval, info => { if (info.changesNotSentForReview) console.log(M().review); });
}

async function iosAssets(assets: ReleaseAssets, images: Images, approval?: string) {
  console.log(M().ios);
  const selection = await selectEditableAppStoreVersion(assets.target, { versionString: assets.version, platform: 'IOS' });
  if (selection.status !== 'selected' || selection.version.platform !== 'IOS') throw new Error(M().invalid);
  const { version } = selection;
  const build = await resolveAppStoreVersionBuild(version);
  if (build.status !== 'ready' || build.buildNumber !== String(assets.versionCode)) throw new Error(M().invalid);
  check(await checkAppStoreVersionRisks(assets.target, version));
  const locales = (await getVersionLocalizations(version.id)).filter(l => l.locale === assets.locale);
  if (locales.length !== 1 || !locales[0].id) throw new Error(M().invalid);
  const loc = locales[0];
  const sets = images.length ? await listScreenshotSets(loc.id) : [];
  const existing = sets.flatMap(set => set.screenshots.map(s => ({ type: set.displayType, id: s.id, file: s.fileName })));
  if (images.some(i => existing.some(s => s.type === i.type && s.file === path.basename(i.snapshot)))) throw new Error(M().image);
  approve(assets, images, { versionId: version.id, buildId: build.id, localizationId: loc.id, notes: loc.whatsNew, existing }, approval);
  if (!approval) return;
  for (const image of images) {
    const uploaded = await uploadScreenshot(loc.id, image.type, image.snapshot);
    console.log(JSON.stringify({ file: image.file, id: uploaded.id }));
  }
  if (assets.notes) await updateVersionLocalization(loc.id, { whatsNew: assets.notes });
}

export async function runReleaseAssets(argv: string[]) {
  const [platform, version, code, flag, approval, yes] = argv;
  if ((platform !== 'ios' && platform !== 'android') || !version || !/^\d+$/.test(code) ||
      (argv.length !== 3 && !(argv.length === 6 && flag === '--apply-assets' && /^[a-f0-9]{64}$/.test(approval) && yes === '--yes'))) {
    throw new Error(M().usage);
  }
  const assets = readReleaseAssets(platform, version, Number(code));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mimi-seed-assets-'));
  try {
    const images = stageImages(assets, dir);
    await (platform === 'android' ? playAssets : iosAssets)(assets, images, approval);
    if (approval) console.log(M().applied);
  } catch (error) {
    if (approval) console.error(M().partial);
    throw error;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
