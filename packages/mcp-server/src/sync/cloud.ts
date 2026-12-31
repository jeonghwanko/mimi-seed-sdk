import { google } from '../lib/googleapis-lite.js';
import { requireAuth } from '../helpers.js';
import { adTypesForFormat, listApps } from '../admob/tools.js';
import { GA4_ADMIN_READ_SCOPES, GA4_SCOPE } from '../ga4/tools.js';
import { check } from './files.js';
import { empty, type For, type Snapshot } from './model.js';

type Cloud = For<'firebase' | 'ga4' | 'admob'>;
function firebasePath(t: For<'firebase'>) {
  const android = t.appId.includes(':android:');
  return {android, name:'projects/' + t.projectId + (android ? '/androidApps/' : '/iosApps/') + t.appId};
}
const stream = (t: For<'ga4'>) => 'properties/' + t.propertyId + '/dataStreams/' + t.streamId;

export async function readCloud(t: Cloud) {
  const auth = await requireAuth(t.service === 'ga4' ? GA4_ADMIN_READ_SCOPES : undefined, t.profile);
  const s = empty();
  if (t.service === 'firebase') {
    const {android, name} = firebasePath(t);
    const projects = google.firebase('v1beta1').projects;
    const {data} = android ? await projects.androidApps.get({auth, name}) : await projects.iosApps.get({auth, name});
    check(data.appId === t.appId && data.projectId === t.projectId, 'firebase_target');
    s.fields.displayName = data.displayName ?? null;
    s.observed = {state:data.state ?? null, etag:data.etag ?? null, platform:android ? 'android' : 'ios',
      identifier:('packageName' in data ? data.packageName : 'bundleId' in data ? data.bundleId : null) ?? null};
  } else if (t.service === 'ga4') {
    const name = stream(t);
    const {data} = await google.analyticsadmin('v1beta').properties.dataStreams.get({auth, name});
    check(data.name === name && data.type, 'ga4_target');
    s.fields.displayName = data.displayName ?? null;
    s.observed = {type:data.type, firebaseAppId:data.androidAppStreamData?.firebaseAppId ?? data.iosAppStreamData?.firebaseAppId ?? null,
      measurementId:data.webStreamData?.measurementId ?? null};
  } else {
    const app = (await listApps(auth,t.accountId)).find(a => a.appId === t.appId);
    check(app && app.platform, 'admob_target');
    s.observed = {platform:app.platform, manualName:app.manualAppInfo?.displayName ?? null,
      storeName:app.linkedAppInfo?.displayName ?? null, storeId:app.linkedAppInfo?.appStoreId ?? null};
    // The stable API omits reward settings. Never treat a failed beta read as an empty inventory.
    const units = google.admob('v1beta').accounts.adUnits;
    let pageToken: string | undefined;
    do {
      const page = await units.list({auth,parent:'accounts/' + t.accountId,pageSize:100,pageToken});
      for (const u of page.data.adUnits ?? []) {
        if (u.appId !== t.appId) continue;
        check(u.adUnitId && u.displayName && u.adFormat, 'admob_incomplete');
        const key = 'unit.' + u.adUnitId.split('/').pop();
        check(!Object.hasOwn(s.observed, key + '.id'), 'admob_duplicate');
        s.observed[key + '.id'] = u.adUnitId;
        s.observed[key + '.displayName'] = u.displayName;
        s.observed[key + '.adFormat'] = u.adFormat;
        s.observed[key + '.unitType'] = u.rewardSettings?.unitType ?? null;
        s.observed[key + '.unitAmount'] = u.rewardSettings?.unitAmount ?? null;
      }
      pageToken = page.data.nextPageToken ?? undefined;
    } while (pageToken);
    s.observed = Object.fromEntries(Object.entries(s.observed).sort(([a],[b]) => a.localeCompare(b,'en')));
  }
  return s;
}

export async function writeCloud(t: Cloud, before: Snapshot, after: Snapshot) {
  const auth = await requireAuth(t.service === 'ga4' ? GA4_SCOPE : undefined, t.profile);
  const displayName = after.fields.displayName;
  if (t.service === 'ga4') {
    await google.analyticsadmin('v1beta').properties.dataStreams.patch({
      auth, name:stream(t), updateMask:'displayName', requestBody:{displayName},
    });
  } else if (t.service === 'firebase') {
    const {android,name} = firebasePath(t);
    const params = {auth,name,updateMask:'displayName',requestBody:{displayName,etag:before.observed.etag ?? undefined}};
    const projects = google.firebase('v1beta1').projects;
    if (android) await projects.androidApps.patch(params);
    else await projects.iosApps.patch(params);
  } else {
    const receipt: Record<string,string> = {};
    for (const [index,unit] of after.createUnits.entries()) {
      const {data} = await google.admob('v1beta').accounts.adUnits.create({
        auth, parent:'accounts/' + t.accountId,
        requestBody:{appId:t.appId, ...unit, adTypes:adTypesForFormat(unit.adFormat)},
      }, {retry:false});
      check(data.adUnitId && data.appId === t.appId, 'admob_create_id');
      receipt['created.'+index] = data.adUnitId;
    }
    return receipt;
  }
}
