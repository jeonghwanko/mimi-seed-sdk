import { mkdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fetchWithTimeout, HTTP_TRANSFER_TIMEOUT_MS } from '../lib/http.js';
import { registerAsset } from './project.js';
import { downloadLimited, hasMp4Signature } from './providers.js';
import type { VideoAsset } from './types.js';
import type { ClipJob } from './clip-jobs.js';
import { clipMessages as M } from './clip-messages.js';

const MAX_CLIP_BYTES = 200 * 1024 * 1024;

/** 결과 파일 호스트 — fal CDN 과 fal 의 GCS 버킷만. */
export function assertOutputUrl(value: string): URL {
  const url = new URL(value);
  const host = url.hostname;
  const allowed = url.protocol === 'https:' && (
    host === 'fal.media' || host.endsWith('.fal.media') ||
    (host === 'storage.googleapis.com' && url.pathname.startsWith('/falserverless/'))
  );
  if (!allowed) throw new Error(M().badOutputUrl(host));
  return url;
}

async function fetchOutput(value: string): Promise<Response> {
  let current = assertOutputUrl(value);
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    // 키 없이 받는다 — 결과 파일은 서명된 공개 URL 이다.
    const response = await fetchWithTimeout(current, { redirect: 'manual' }, HTTP_TRANSFER_TIMEOUT_MS);
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    if (!location) throw new Error(M().noLocation);
    await response.body?.cancel();
    current = assertOutputUrl(new URL(location, current).toString());
  }
  throw new Error(M().tooManyRedirects);
}

export async function downloadClip(projectDir: string, job: ClipJob): Promise<VideoAsset> {
  const response = await fetchOutput(job.outputUrl!);
  if (!response.ok) throw new Error(M().downloadFailed(response.status));
  const assetId = `fal-${job.id}`;
  const destination = path.join(path.resolve(projectDir), 'assets', 'generated', `${assetId}.mp4`);
  mkdirSync(path.dirname(destination), { recursive: true });
  await downloadLimited(response, destination, MAX_CLIP_BYTES);
  if (!hasMp4Signature(destination)) {
    unlinkSync(destination);
    throw new Error(M().notMp4);
  }
  // 자산 id 를 요청 id 에서 만든다 — 상태 조회가 겹쳐도 같은 자산을 덮어쓸 뿐 둘이 되지 않는다.
  return registerAsset(projectDir, {
    id: assetId,
    kind: 'video',
    sourceType: 'generated',
    path: destination,
    license: M().license(job.model),
    allowedForRendering: true,
    provider: `fal:${job.model}`,
    prompt: job.prompt,
  });
}
