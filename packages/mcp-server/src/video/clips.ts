// AI 영상 클립 — fal 큐 API 로 장면 클립을 요청하고, 상태 조회 때 결과를 받아 자산으로 등록한다.
//
// 설계: docs/design/media-generation-providers.md §4.2–§5, §9 Q1.
// - 요청 기록(.jobs/clip-<uuid>.json)은 제출 **전에** 쓴다. MCP 가 재시작돼도 이어서 조회할 수 있다.
// - 같은 (장면·모델·프롬프트·이미지) 요청이 이미 진행 중이거나 결과가 애매하면 resubmit 없이는 다시 보내지 않는다.
//   fal 에는 중복 방지 키가 없어서, 눈먼 재시도가 두 번 과금되는 유일한 길이다.
// - 상태·결과 URL 은 fal 이 돌려준 값을 쓰고(경로를 직접 만들지 않는다), 호출 전마다 queue.fal.run 인지 확인한다.
//   API 키가 다른 호스트로 새면 안 된다. 결과 파일 다운로드에는 키를 붙이지 않는다.

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fetchWithTimeout } from '../lib/http.js';
import { encodePathSegment } from '../lib/url-path.js';
import { sanitizeExternalText } from './providers.js';
import { clipJobPath, listJobs, saveJob, updateJob, type ClipJob } from './clip-jobs.js';
import { planClips, type GenerateClipInput, type PlannedClip } from './clip-plan.js';
import { apiKey, assertQueueUrl, QUEUE_ORIGIN, queueStatus, readBody } from './clip-queue.js';
import { clipMessages as M } from './clip-messages.js';

export { FAL_MODEL, clipJobSchema, type ClipJob } from './clip-jobs.js';
export { planClips, previewClips, type ClipSceneInput, type GenerateClipInput } from './clip-plan.js';
export { assertQueueUrl } from './clip-queue.js';
export { assertOutputUrl } from './clip-download.js';
export { getClipStatus } from './clip-status.js';

function requestBody(clip: PlannedClip, extra: GenerateClipInput['input']): Record<string, unknown> {
  const body: Record<string, unknown> = {
    prompt: clip.prompt,
    aspect_ratio: clip.aspectRatio,
    duration: String(clip.durationSec),
  };
  if (clip.image) {
    body.image_url = `data:${clip.image.mime};base64,${readFileSync(clip.image.path).toString('base64')}`;
  }
  return { ...body, ...(extra ?? {}) };
}

export async function submitClips(input: GenerateClipInput) {
  const plan = planClips(input);
  const blocked = plan.clips.filter((clip) => clip.duplicateOf);
  if (blocked.length && !input.resubmit) {
    const first = blocked[0];
    throw new Error(M().duplicate(first.sceneId, first.duplicateOf!.jobId, first.duplicateOf!.status));
  }
  const key = apiKey();
  const modelPath = input.model.split('/').map(encodePathSegment).join('/');
  const submitUrl = `${QUEUE_ORIGIN}/${modelPath}`;
  const results: Array<{ sceneId: string; clipJobId: string; status: ClipJob['status']; error?: string }> = [];

  for (const clip of plan.clips) {
    const now = new Date().toISOString();
    let job = saveJob(input.projectDir, {
      id: randomUUID(),
      kind: 'clip',
      provider: 'fal',
      model: input.model,
      sceneId: clip.sceneId,
      prompt: clip.prompt,
      promptHash: clip.promptHash,
      imageAssetId: clip.image?.assetId,
      imageSha256: clip.image?.sha256,
      durationSec: clip.durationSec,
      aspectRatio: clip.aspectRatio,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    });

    let response: Response;
    let body: Awaited<ReturnType<typeof readBody>>;
    try {
      response = await fetchWithTimeout(submitUrl, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: `Key ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(requestBody(clip, input.input)),
      }, { maxAttempts: 1 });
      body = await readBody(response);
    } catch (error) {
      // 응답 전 실패 — fal 이 받았는지 모른다. pending 으로 남겨 중복 제출을 막고, 남은 장면은 보내지 않는다.
      job = updateJob(input.projectDir, job, { error: `${M().submitUnclear} (${sanitizeExternalText((error as Error).message, 300)})` });
      results.push({ sceneId: clip.sceneId, clipJobId: job.id, status: job.status, error: job.error });
      break;
    }
    const { text, json } = body;
    if (!response.ok) {
      const message = M().submitFailed(response.status, sanitizeExternalText(text, 500));
      // Only a definite rejection allows a fresh submission without explicit resubmit.
      const rejected = response.status >= 400 && response.status < 500 && response.status !== 408;
      job = updateJob(input.projectDir, job, rejected
        ? { status: 'failed', error: message }
        : { error: `${message} — ${M().submitUnclear}` });
      results.push({ sceneId: clip.sceneId, clipJobId: job.id, status: job.status, error: job.error });
      if (!rejected) break;
      continue;
    }
    const parsed = queueStatus.safeParse(json);
    const data = parsed.success ? parsed.data : {};
    let urlProblem: string | undefined;
    try {
      assertQueueUrl(data.status_url ?? '');
      assertQueueUrl(data.response_url ?? '');
    } catch (error) {
      urlProblem = data.status_url && data.response_url ? (error as Error).message : M().badResponse;
    }
    if (!data.request_id || !data.status_url || !data.response_url || urlProblem) {
      // fal 은 요청을 받았다(200). 요청 id 는 남기고 pending 으로 둔다 — 다시 보내면 두 번 과금된다.
      // 이미 보낸 장면의 결과도 잃지 않게 던지지 않고 돌려준다.
      const requestId = data.request_id?.slice(0, 200);
      job = updateJob(input.projectDir, job, {
        providerRequestId: requestId,
        error: `${urlProblem ?? M().badResponse} ${requestId ? M().acceptedUnusable(requestId) : M().submitUnclear}`,
      });
      results.push({ sceneId: clip.sceneId, clipJobId: job.id, status: job.status, error: job.error });
      break;
    }
    job = updateJob(input.projectDir, job, {
      status: 'submitted',
      providerRequestId: data.request_id.slice(0, 200),
      statusUrl: data.status_url,
      responseUrl: data.response_url,
      error: undefined,
    });
    results.push({ sceneId: clip.sceneId, clipJobId: job.id, status: job.status });
  }
  return { provider: 'fal', model: input.model, jobs: results, next: 'video_clip_status' };
}

export const __testing = { requestBody, listJobs, clipJobPath };
