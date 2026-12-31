import { createHash } from 'node:crypto';
import { z } from 'zod';
import { androidPackageName } from '../lib/package-name.js';
import { GOOGLE_PROFILE_ID } from '../auth/google-auth.js';
import { APPSTORE_SPECS } from '../checks/screenshots.js';

const alias = z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/).refine(s => !/^(con|prn|aux|nul|com\d|lpt\d)$/.test(s));
const numeric = z.string().regex(/^[1-9]\d*$/);
const locale = z.string().regex(/^[a-z]{2,3}(-[a-zA-Z0-9]{2,8})*$/);
const profile = z.string().regex(GOOGLE_PROFILE_ID).optional();
const common = { id: alias };
export const playType = z.enum(['icon', 'featureGraphic', 'phoneScreenshots', 'sevenInchScreenshots', 'tenInchScreenshots']);
const appleType = z.string().refine(t => Object.hasOwn(APPSTORE_SPECS, t) && t.startsWith('APP_I'));
const target = z.discriminatedUnion('service', [
  z.strictObject({ ...common, service: z.literal('playstore'), packageName: androidPackageName, locale,
    images: z.array(playType).default([]) }),
  z.strictObject({ ...common, service: z.literal('appstore'), appId: numeric, locale,
    version: z.string().regex(/^\d+(\.\d+){0,3}$/), images: z.array(appleType).default([]) }),
  z.strictObject({ ...common, service: z.literal('admob'), profile, accountId: z.string().regex(/^pub-\d+$/),
    appId: z.string().regex(/^ca-app-pub-\d+~\d+$/) }),
  z.strictObject({ ...common, service: z.literal('firebase'), profile, projectId: z.string().regex(/^[a-z0-9][a-z0-9-]{2,62}$/),
    appId: z.string().regex(/^\d+:\d+:(android|ios):[a-zA-Z0-9]+$/) }),
  z.strictObject({ ...common, service: z.literal('ga4'), profile, propertyId: numeric, streamId: numeric }),
]);
export type Target = z.infer<typeof target>;
export type For<S extends Target['service']> = Extract<Target, {service:S}>;
export const config = z.strictObject({ targets: z.array(target).min(1) }).superRefine(({ targets }, ctx) => {
  const ids = new Set<string>(), resources = new Set<string>();
  for (const t of targets) {
    // App info is shared across versions for the same iOS app and locale.
    const key = t.service === 'playstore' ? [t.service, t.packageName, t.locale]
      : t.service === 'appstore' ? [t.service, t.appId, t.locale]
      : t.service === 'ga4' ? [t.service, t.propertyId, t.streamId] : [t.service, t.appId];
    const resource = key.join('/').toLowerCase();
    if (ids.has(t.id) || resources.has(resource) || ('images' in t && new Set(t.images).size !== t.images.length)
      || (t.service === 'admob' && !t.appId.startsWith('ca-app-' + t.accountId + '~'))) {
      ctx.addIssue({code: 'custom', message: 'Duplicate or inconsistent target', path: ['targets', t.id]});
    }
    ids.add(t.id);
    resources.add(resource);
  }
});

const createUnit = z.strictObject({
  displayName: z.string().trim().min(1).max(80),
  adFormat: z.enum(['BANNER','INTERSTITIAL','REWARDED','REWARDED_INTERSTITIAL','APP_OPEN','NATIVE']),
  rewardSettings: z.strictObject({ unitType: z.string().trim().min(1), unitAmount: numeric }).optional(),
}).refine(u => (u.adFormat === 'REWARDED') === !!u.rewardSettings);
export type Unit = z.infer<typeof createUnit>;
const fileName = z.string().regex(/^[A-Za-z0-9_-]{1,90}\.(png|jpg|jpeg)$/);
const scalar = z.string().nullable();
const record = z.record(z.string().regex(/^[a-zA-Z0-9_.~-]+$/), scalar);
export const localSchema = z.strictObject({
  schema: z.literal(1), target, base: z.string().regex(/^[a-f0-9]{64}$/),
  fields: record, observed: record,
  images: z.record(z.string().regex(/^\w+$/), z.array(fileName).max(10)),
  createUnits: z.array(createUnit).max(20),
});
export type Local = z.infer<typeof localSchema>;
export type Data = Pick<Local, 'fields'|'observed'|'images'|'createUnits'>;
export interface Snapshot extends Data { bytes: Map<string, Buffer> }
export type WriteReceipt = Record<string, string>;
export type Adapter = {
  read(t: Target): Promise<Snapshot>;
  write(t: Target, before: Snapshot, after: Snapshot, staging: string): Promise<void | WriteReceipt>;
};
export function empty(): Snapshot {
  return { fields: {}, observed: {}, images: {}, createUnits: [], bytes: new Map() };
}

export function stable(value: unknown): string {
  return JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
}
export const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export function view(s: Snapshot) {
  const images = Object.fromEntries(Object.entries(s.images).map(([type, names]) =>
    [type, names.map(file => ({ file, sha256: hash(s.bytes.get(file)!) }))]));
  return { fields: s.fields, observed: s.observed, createUnits: s.createUnits, images };
}
export const revision = (t: Target, s: Snapshot) => hash(stable({ target: t, ...view(s) }));
export function changes(before: Snapshot, after: Snapshot) {
  const a = view(before), b = view(after);
  const rows: {path: string; remote: unknown; local: unknown}[] = [];
  for (const key of ['fields', 'observed', 'images'] as const) {
    for (const name of [...new Set([...Object.keys(a[key]), ...Object.keys(b[key])])].sort()) {
      const remote = a[key][name] ?? null, local = b[key][name] ?? null;
      if (Object.hasOwn(a[key],name) !== Object.hasOwn(b[key],name) || stable(remote) !== stable(local)) {
        rows.push({ path: key + '.' + name, remote, local });
      }
    }
  }
  if (b.createUnits.length) rows.push({path:'createUnits', remote:[], local:b.createUnits});
  return rows;
}
