import fs from 'node:fs';
import path from 'node:path';
import { renameWithRetry } from '#core/atomic-write.js';
import { config, localSchema, revision, stable, type Snapshot, type Target } from './model.js';

export class SyncError extends Error {}
export function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new SyncError(reason);
}

export const maxImage = 50 * 1024 * 1024;
export function addImage(s: Snapshot, name: string, bytes: Buffer) {
  check(bytes.length && bytes.length <= maxImage && !s.bytes.has(name), 'invalid_image');
  check([...s.bytes.values()].reduce((size, b) => size + b.length, bytes.length) <= 256 * 1024 * 1024, 'target_too_large');
  s.bytes.set(name, bytes);
}

function regular(file: string, limit: number) {
  const stat = fs.lstatSync(file, {throwIfNoEntry:false});
  check(stat?.isFile() && stat.size <= limit, 'missing_or_unsafe_file');
  return fs.readFileSync(file);
}

function json(file: string): unknown {
  const bytes = regular(file, 2 * 1024 * 1024);
  try { return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); }
  catch { throw new SyncError('invalid_json'); }
}

export function targets(root: string, only?: string) {
  const data = config.parse(json(path.join(root, 'mimi-sync.json')));
  const selected = data.targets.filter(t => !only || t.id === only);
  check(selected.length, 'unknown_target');
  return selected.sort((a,b) => a.id.localeCompare(b.id, 'en'));
}

// Only fixed, validated names below the working directory. Never follow a symlink.
function directory(dir: string) {
  const stat = fs.lstatSync(dir, {throwIfNoEntry:false});
  check(!stat || stat.isDirectory(), 'unsafe_directory');
  return !!stat;
}

// An atomic directory creation also excludes sync processes in other terminals.
export function lockProject(root: string) {
  const parent = path.join(root, 'mimi-sync');
  if (!directory(parent)) fs.mkdirSync(parent, {recursive:true});
  const lock = path.join(parent,'.lock');
  try { fs.mkdirSync(lock); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new SyncError('sync_in_progress');
    throw err;
  }
  return () => fs.rmdirSync(lock);
}

export function local(root: string, t: Target) {
  const parent = path.join(root, 'mimi-sync'), dir = path.join(parent, t.id);
  if (!directory(parent) || !directory(dir)) return;
  return readSnapshot(dir,t);
}

function readSnapshot(dir: string, t: Target) {
  const {base, target, fields, observed, images, createUnits} = localSchema.parse(json(path.join(dir, 'state.json')));
  check(stable(target) === stable(t), 'target_mismatch');
  const data: Snapshot = {fields, observed, images, createUnits, bytes:new Map()};
  const names = Object.values(images).flat();
  const listed = fs.readdirSync(dir);
  check(listed.length === names.length + 1 && new Set(names.map(n => n.toLowerCase())).size === names.length
    && names.every(n => listed.includes(n)), 'unexpected_or_missing_files');
  for (const name of names) addImage(data, name, regular(path.join(dir, name), maxImage));
  return {base, data, current:revision(t, data)};
}

export function stage(dir: string, s: Snapshot) {
  for (const [name, bytes] of s.bytes) fs.writeFileSync(path.join(dir, name), bytes, {flag:'wx'});
}

export function save(root: string, t: Target, s: Snapshot, expected?: string) {
  const parent = path.join(root, 'mimi-sync'), dir = path.join(parent, t.id);
  if (!directory(parent)) fs.mkdirSync(parent);
  const data = localSchema.parse({schema:1, target:t, base:revision(t,s), fields:s.fields,
    observed:s.observed, images:s.images, createUnits:s.createUnits});
  const tmp = fs.mkdtempSync(path.join(parent, '.sync-'));
  const fresh = path.join(tmp, 'new'), old = path.join(tmp, 'old');
  try {
    fs.mkdirSync(fresh);
    fs.writeFileSync(path.join(fresh, 'state.json'), JSON.stringify(data, null, 2) + '\n');
    stage(fresh,s);
    check(local(root,t)?.current === expected, 'local_changed');
    if (expected) renameWithRetry(dir, old);
    try {
      // Recheck the directory we actually moved before discarding any files.
      if (expected) check(directory(old) && readSnapshot(old,t).current === expected, 'local_changed');
      renameWithRetry(fresh, dir);
    }
    catch (err) {
      if (expected) renameWithRetry(old, dir);
      throw err;
    }
    if (expected) fs.rmSync(old, {recursive:true});
  } finally {
    // Keep the previous snapshot if the OS prevented rollback.
    if (!fs.existsSync(old)) fs.rmSync(tmp, {recursive:true, force:true});
  }
}
