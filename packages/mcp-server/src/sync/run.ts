import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { check, local, lockProject, save, stage, SyncError, targets } from './files.js';
import { changes, hash, revision, stable, type Adapter, type Snapshot, type Target, type WriteReceipt } from './model.js';
import { hashes, replacesGroup, validateImages } from './images.js';
import { readCloud, writeCloud } from './cloud.js';
import { readApple, readPlay, writeApple, writePlay } from './stores.js';

export const providers: Adapter = {
  read: t => t.service === 'playstore' ? readPlay(t) : t.service === 'appstore' ? readApple(t) : readCloud(t),
  write: (t,a,b,dir) => t.service === 'playstore' ? writePlay(t,a,b,dir)
    : t.service === 'appstore' ? writeApple(t,a,b,dir) : writeCloud(t,a,b),
};

function options(argv: string[]) {
  const [command, ...args] = argv;
  check(['pull','diff','apply'].includes(command), 'usage');
  let only: string | undefined, approval: string | undefined, force = false, yes = false;
  while (args.length) {
    const flag = args.shift();
    if (flag === '--only' && !only && /^[a-z][a-z0-9_-]*$/.test(args[0] ?? '')) only = args.shift();
    else if (command === 'pull' && flag === '--force' && !force) force = true;
    else if (command === 'apply' && flag === '--yes' && !yes) yes = true;
    else if (command === 'apply' && flag === '--approve' && !approval && /^[a-f0-9]{64}$/.test(args[0] ?? '')) approval = args.shift();
    else throw new SyncError('usage');
  }
  check(yes === !!approval, 'usage');
  return {command, only, approval, force};
}

const lengths: Record<string, number> = {title:30, shortDescription:80, fullDescription:4000, name:30,
  subtitle:30, description:4000, keywords:100, promotionalText:170, whatsNew:4000, displayName:100};
const editable = new Set(['PREPARE_FOR_SUBMISSION','REJECTED','METADATA_REJECTED','DEVELOPER_REJECTED']);
const keys = (v: object) => stable(Object.keys(v).sort());

function validate(t: Target, a: Snapshot, b: Snapshot, dir: string) {
  check(stable(a.observed) === stable(b.observed), 'read_only_observed');
  check(keys(a.fields) === keys(b.fields) && keys(a.images) === keys(b.images), 'invalid_keys');
  for (const [key, value] of Object.entries(b.fields)) {
    if (value === a.fields[key]) continue;
    check(value?.trim() && (key === 'keywords' ? Buffer.byteLength(value) : [...value].length) <= lengths[key], 'invalid_field:' + key);
  }
  if (b.createUnits.length) {
    check(t.service === 'admob', 'create_units_only_admob');
    const names = new Set(Object.entries(a.observed).filter(([k]) => k.endsWith('.displayName')).map(([,v]) => v));
    for (const unit of b.createUnits) {
      check(!names.has(unit.displayName), 'duplicate_unit');
      names.add(unit.displayName);
    }
  }
  if (t.service === 'appstore') {
    check(editable.has(a.observed.state!), 'ios_not_editable');
    if (a.fields.name !== b.fields.name || a.fields.subtitle !== b.fields.subtitle) {
      check(editable.has(a.observed.appInfoState!), 'ios_info_not_editable');
    }
  }
  if (t.service === 'firebase') check(a.observed.state === 'ACTIVE', 'firebase_not_active');
  validateImages(t,a,b,dir);
}

function verified(t: Target, before: Snapshot, wanted: Snapshot, got: Snapshot, receipt: WriteReceipt | void) {
  check(stable(wanted.fields) === stable(got.fields), 'verify_fields');
  if (t.service === 'appstore') {
    for (const key of ['versionId','localizationId','appInfoLocalizationId']) {
      check(before.observed[key] === got.observed[key], 'verify_apple_target');
    }
  }
  for (const [index,u] of wanted.createUnits.entries()) {
    const matches = Object.keys(got.observed).filter(k => k.endsWith('.displayName') && got.observed[k] === u.displayName);
    const prefix = matches[0]?.slice(0,-'displayName'.length);
    const created = receipt?.['created.'+index];
    check(created && matches.length === 1 && got.observed[prefix+'id'] === created && got.observed[prefix+'adFormat'] === u.adFormat &&
      (!u.rewardSettings || (got.observed[prefix+'unitAmount'] === u.rewardSettings.unitAmount &&
        got.observed[prefix+'unitType'] === u.rewardSettings.unitType)), 'verify_unit');
  }
  for (const type of Object.keys(wanted.images)) {
    // Apple CDN renditions can differ from uploaded bytes. Verify all IDs in order.
    if (t.service === 'appstore') {
      check(got.images[type]?.length === wanted.images[type].length && wanted.images[type].every((_,i) => {
        const key = type+'.'+(i+1);
        const id = i < before.images[type].length ? before.observed[key] : receipt?.[key];
        return id && id === got.observed[key];
      }), 'verify_apple_images');
    } else check(stable(hashes(wanted,type)) === stable(hashes(got,type)), 'verify_play_images');
  }
}

export async function runSync(argv: string[], root = process.cwd(), adapter = providers) {
  const {command, only, approval, force} = options(argv);
  const selected = targets(root,only);
  const checkConfig = () => check(stable(targets(root,only)) === stable(selected), 'config_changed');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'mimi-sync-'));
  const done: string[] = [];
  let active = '', writing = false;
  let unlock: (() => void) | undefined;
  try {
    // Even a Play read opens an edit that can invalidate another edit.
    if (command === 'pull' || approval || selected.some(t => t.service === 'playstore')) unlock = lockProject(root);
    const rows = [];
    for (const t of selected) {
      active = t.id;
      const file = local(root,t);
      if (command !== 'pull') check(file, 'pull_first');
      const remote = await adapter.read(t);
      const base = revision(t,remote);
      if (command === 'pull') check(!file || file.base === file.current || file.current === base || force, 'local_edits');
      const dir = path.join(tmp,t.id);
      const delta = file ? changes(remote,file.data) : [];
      let blocked: string | undefined;
      if (command !== 'pull' && file && delta.length) {
        if (file.base !== base) blocked = 'remote_changed';
        else {
          fs.mkdirSync(dir);
          stage(dir,file.data);
          try { validate(t,remote,file.data,dir); }
          catch (err) {
            if (!(err instanceof SyncError)) throw err;
            blocked = err.message;
          }
        }
      }
      rows.push({t,file,remote,dir,review:{id:t.id, service:t.service, remote:base, local:file?.current,
        blocked, changes:delta, ...(t.service === 'playstore' && delta.length ? {playReviewPossible:true,
          replaceGroups:file && !blocked ? t.images.filter(type =>
            replacesGroup(hashes(remote,type), hashes(file.data,type))) : []} : {})}});
    }
    checkConfig();
    if (command === 'pull') {
      for (const {t,file,remote} of rows) {
        active = t.id;
        save(root,t,remote,file?.current);
        done.push(t.id);
      }
      return {status:'pulled', targets:done};
    }

    const review = rows.map(row => row.review);
    const changed = rows.filter(row => row.review.changes.length);
    const blocked = review.some(r => r.blocked);
    const digest = hash(stable({schema:1,review}));
    if (!approval) return {status:blocked ? 'blocked' : changed.length ? 'preview' : 'clean',
      targets:review, approval:!blocked && changed.length ? digest : undefined};
    check(!blocked && digest === approval && changed.length, 'review_changed');
    for (const {t,file,dir,remote} of changed) {
      active = t.id;
      check(file && revision(t,await adapter.read(t)) === file.base, 'remote_changed');
      checkConfig();
      const latest = local(root,t);
      check(latest?.current === file.current && latest.base === file.base, 'local_changed');
      writing = true;
      const receipt = await adapter.write(t,remote,file.data,dir);
      const fresh = await adapter.read(t);
      verified(t,remote,file.data,fresh,receipt);
      checkConfig();
      save(root,t,fresh,file.current);
      done.push(t.id);
      writing = false;
    }
    return {status:'applied', targets:done};
  } catch (error) {
    throw new SyncFailure(active,done,writing,error);
  } finally {
    try { unlock?.(); } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
  }
}

export class SyncFailure extends Error {
  constructor(readonly target: string, readonly completed: string[], readonly mayHaveWritten: boolean, cause: unknown) {
    super(cause instanceof SyncError ? cause.message : 'sync_failed', {cause});
  }
}
