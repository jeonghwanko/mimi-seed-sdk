import path from 'node:path';
import { fetchWithTimeout } from '../lib/http.js';
import { validateAppStoreScreenshots, validatePlayStoreScreenshots } from '../checks/screenshots.js';
import { addImage, check, maxImage } from './files.js';
import { hash, type Snapshot, type Target } from './model.js';

export async function download(source: string, apple: boolean) {
  const url = new URL(source);
  const domains = apple ? ['mzstatic.com'] : ['googleusercontent.com', 'ggpht.com'];
  check(url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    domains.some(domain => url.hostname.endsWith('.' + domain)), 'image_origin');
  const res = await fetchWithTimeout(url, { redirect:'error' });
  check(res.ok && res.body && Number(res.headers.get('content-length') ?? 0) <= maxImage, 'image_download');
  const reader = res.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      check(size <= maxImage, 'image_too_large');
      chunks.push(chunk.value);
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks);
}

function extension(bytes: Buffer) {
  if (bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a') return 'png';
  check(bytes.subarray(0,3).toString('hex') === 'ffd8ff', 'image_format');
  return 'jpg';
}

export function append(s: Snapshot, type: string, bytes: Buffer) {
  const names = s.images[type];
  const file = type + '-' + String(names.length + 1).padStart(2,'0') + '.' + extension(bytes);
  addImage(s, file, bytes);
  names.push(file);
}

export function hashes(s: Snapshot, type: string) {
  return s.images[type].map(n => hash(s.bytes.get(n)!));
}

export function replacesGroup(current: string[], next: string[]) {
  return current.some((sha,i) => sha !== next[i]);
}

export function validateImages(t: Target, before: Snapshot, after: Snapshot, dir: string) {
  for (const [type, files] of Object.entries(after.images)) {
    const old = hashes(before, type), next = hashes(after, type);
    const ios = t.service === 'appstore';
    const single = type === 'icon' || type === 'featureGraphic';
    check(files.length <= (ios ? 10 : single ? 1 : 8) && files.length >= old.length, 'image_count');
    if (ios) check(!replacesGroup(old,next), 'ios_append_only');
    for (const [i,name] of files.entries()) {
      const bytes = after.bytes.get(name)!;
      const ext = extension(bytes);
      check(name === type + '-' + String(i+1).padStart(2,'0') + '.' + ext, 'image_filename');
      if (next[i] === old[i]) continue;
      const file = path.join(dir,name);
      if (type === 'icon') {
        check(ext === 'png' && bytes.length >= 24 && bytes.readUInt32BE(16) === 512 &&
          bytes.readUInt32BE(20) === 512 && bytes.length <= 1024 * 1024, 'play_icon');
      } else {
        const [result] = ios ? validateAppStoreScreenshots([file],type) : validatePlayStoreScreenshots([file],type);
        check(result.valid, 'image_dimensions:' + name);
      }
    }
  }
}
