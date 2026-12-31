import path from 'node:path';
import { z } from 'zod';
import { requirePlayStoreAuth } from '../helpers.js';
import { publisher, withEdit } from '../playstore/edits.js';
import { uploadImageInEdit } from '../playstore/images.js';
import { listAppInfoLocalizations, updateAppInfoLocalization } from '../appstore/apps.js';
import { selectAppStoreVersionForStatus, selectEditableAppStoreVersion } from '../appstore/release-target.js';
import { getVersionLocalizations, updateVersionLocalization } from '../appstore/versions.js';
import { listScreenshotSets, uploadScreenshot } from '../appstore/screenshots.js';
import { append, download, hashes, replacesGroup } from './images.js';
import { empty, hash, stable, type For, type Snapshot } from './model.js';
import { check } from './files.js';

type Play = For<'playstore'>;
type Apple = For<'appstore'>;
type Auth = Awaited<ReturnType<typeof requirePlayStoreAuth>>;

async function playListing(t: Play, auth: Auth, editId: string, expected?: Snapshot) {
  const args = {auth, packageName:t.packageName, language:t.locale, editId};
  const {data} = await publisher().edits.listings.get(args);
  check(data.language === t.locale && data.title, 'play_locale');
  const s = empty();
  s.fields = {title:data.title, shortDescription:data.shortDescription ?? null, fullDescription:data.fullDescription ?? null};
  s.observed.video = data.video ?? null;
  if (expected) check(stable(expected.fields) === stable(s.fields) && expected.observed.video === s.observed.video, 'play_changed');
  for (const imageType of t.images) {
    const result = await publisher().edits.images.list({...args,imageType});
    const images = result.data.images ?? [];
    if (expected) {
      check(stable(images.map(i => i.sha256)) === stable(hashes(expected,imageType)), 'play_changed');
      continue;
    }
    s.images[imageType] = [];
    for (const image of images) {
      check(image.url && image.sha256, 'play_image_metadata');
      const bytes = await download(image.url,false);
      check(hash(bytes) === image.sha256, 'play_image_checksum');
      append(s,imageType,bytes);
    }
  }
  return s;
}

export async function readPlay(t: Play) {
  const auth = await requirePlayStoreAuth(t.packageName);
  return withEdit(auth,t.packageName,id => playListing(t,auth,id));
}

function patch(before: Snapshot, after: Snapshot, keys = Object.keys(before.fields)) {
  return Object.fromEntries(keys.filter(k => before.fields[k] !== after.fields[k]).map(k => [k, after.fields[k]!]));
}

export async function writePlay(t: Play, before: Snapshot, after: Snapshot, dir: string) {
  const auth = await requirePlayStoreAuth(t.packageName);
  const {packageName, locale:language} = t;
  await withEdit(auth,packageName,async editId => {
    // Compare inside the same edit that will commit, including image order.
    await playListing(t, auth, editId, before);
    const args = {auth,packageName,language,editId};
    const requestBody = patch(before,after);
    if (Object.keys(requestBody).length) await publisher().edits.listings.patch({...args, requestBody});
    for (const imageType of t.images) {
      const current = hashes(before,imageType), next = hashes(after,imageType);
      const replace = replacesGroup(current,next);
      if (replace) await publisher().edits.images.deleteall({...args,imageType});
      for (let i = replace ? 0 : current.length; i < next.length; i++) {
        const file = after.images[imageType][i];
        const uploaded = await uploadImageInEdit(auth,packageName,editId,language,imageType,path.join(dir,file));
        check(uploaded?.sha256 === next[i], 'play_upload_checksum');
      }
    }
  }, true, info => {
    if (info.changesNotSentForReview) console.error(JSON.stringify({id:t.id, changesNotSentForReview:true}));
  });
}

const imageAsset = z.object({templateUrl:z.string(),width:z.number().int().positive(),height:z.number().int().positive()});
export async function readApple(t: Apple) {
  const selection = await selectAppStoreVersionForStatus(t.appId,t.version,'IOS');
  check(selection.status === 'selected', 'ios_version');
  const {version} = selection;
  const matches = (await getVersionLocalizations(version.id)).filter(l => l.locale === t.locale);
  const info = await listAppInfoLocalizations(t.appId,t.locale);
  check(matches.length === 1 && info.localizations.length === 1, 'ios_locale');
  const [loc] = matches, [app] = info.localizations;
  const s = empty();
  s.observed = {versionId:version.id, state:version.state, localizationId:loc.id,
    appInfoState:info.appInfoState, appInfoLocalizationId:app.id, build:version.linkedBuildId ?? null};
  s.fields = {name:app.name ?? null, subtitle:app.subtitle ?? null, description:loc.description ?? null,
    keywords:loc.keywords ?? null, promotionalText:loc.promotionalText ?? null, whatsNew:loc.whatsNew ?? null};
  const sets = t.images.length ? await listScreenshotSets(loc.id,true) : [];
  for (const type of t.images) {
    s.images[type] = [];
    const selected = sets.filter(set => set.displayType === type);
    check(selected.length <= 1, 'ios_screenshot_sets');
    for (const shot of selected[0]?.screenshots ?? []) {
      check(shot.state === 'COMPLETE', 'ios_image_processing');
      const asset = imageAsset.parse(shot.imageAsset);
      const url = asset.templateUrl.replace('{w}',String(asset.width)).replace('{h}',String(asset.height)).replace('{f}','png');
      append(s,type,await download(url,true));
      s.observed[type + '.' + s.images[type].length] = shot.id;
    }
  }
  return s;
}

export async function writeApple(t: Apple, before: Snapshot, after: Snapshot, dir: string) {
  const selection = await selectEditableAppStoreVersion(t.appId,{platform:'IOS',versionString:t.version});
  check(selection.status === 'selected' && selection.version.id === before.observed.versionId, 'ios_not_editable');
  const app = patch(before,after,['name','subtitle']);
  const version = patch(before,after,['description','keywords','promotionalText','whatsNew']);
  if (Object.keys(app).length) await updateAppInfoLocalization(before.observed.appInfoLocalizationId!,app);
  const id = before.observed.localizationId!;
  if (Object.keys(version).length) await updateVersionLocalization(id,version);
  const receipt: Record<string,string> = {};
  for (const type of t.images) {
    const offset = before.images[type].length;
    for (const [index,name] of after.images[type].slice(offset).entries()) {
      const uploaded = await uploadScreenshot(id,type,path.join(dir,name));
      check(uploaded.id, 'ios_upload_id');
      receipt[type+'.'+(offset+index+1)] = uploaded.id;
    }
  }
  return receipt;
}
