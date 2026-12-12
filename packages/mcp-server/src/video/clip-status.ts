import { z } from 'zod';
import { fetchWithTimeout } from '../lib/http.js';
import { loadAssets } from './project.js';
import { sanitizeExternalText } from './providers.js';
import type { VideoAsset } from './types.js';
import { loadJob, updateJob } from './clip-jobs.js';
import { apiKey, assertQueueUrl, queueStatus, readBody } from './clip-queue.js';
import { assertOutputUrl, downloadClip } from './clip-download.js';
import { clipMessages as M } from './clip-messages.js';

const falOutput = z.object({
  video: z.object({ url: z.string() }).optional(),
  videos: z.array(z.object({ url: z.string() })).optional(),
});

function assetById(projectDir: string, id: string | undefined): VideoAsset | undefined {
  return id ? loadAssets(projectDir).assets.find((asset) => asset.id === id) : undefined;
}

export async function getClipStatus(projectDir: string, clipJobId: string) {
  let job = loadJob(projectDir, clipJobId);
  if (job.status === 'succeeded') return { ...job, asset: assetById(projectDir, job.assetId) };
  if (job.status === 'failed') return job;
  if (job.status === 'pending') {
    return { ...job, hint: job.providerRequestId ? M().acceptedUnusable(job.providerRequestId) : M().pending };
  }

  if (!job.outputUrl) {
    const key = apiKey();
    const auth = { Authorization: `Key ${key}`, Accept: 'application/json' };
    if (!job.generationComplete) {
      const statusResponse = await fetchWithTimeout(assertQueueUrl(job.statusUrl!), { redirect: 'error', headers: auth });
      const status = await readBody(statusResponse);
      if (statusResponse.status === 404) return updateJob(projectDir, job, { status: 'failed', error: M().notFound });
      if (statusResponse.status === 202) return updateJob(projectDir, job, { status: 'running' });
      if (!statusResponse.ok) throw new Error(M().submitFailed(statusResponse.status, sanitizeExternalText(status.text, 500)));
      const parsed = queueStatus.safeParse(status.json);
      if (!parsed.success) throw new Error(M().badResponse);
      if (parsed.data.status !== 'COMPLETED') return updateJob(projectDir, job, { status: 'running' });
      // fal 은 실패·취소도 COMPLETED 로 표시하고 error 를 붙인다.
      if (parsed.data.error) {
        return updateJob(projectDir, job, {
          status: 'failed',
          error: sanitizeExternalText(`${parsed.data.error_type ?? 'error'}: ${parsed.data.error}`, 2_000),
        });
      }
      // Record generation separately from delivery, before a result expires or returns an unfamiliar shape.
      job = updateJob(projectDir, job, { generationComplete: true });
    }
    const resultResponse = await fetchWithTimeout(assertQueueUrl(job.responseUrl!), { redirect: 'error', headers: auth });
    const result = await readBody(resultResponse);
    if (!resultResponse.ok) {
      // fal completed generation. A temporary failure to fetch the result must not allow another paid submit.
      if (resultResponse.status === 408 || resultResponse.status === 429 || resultResponse.status >= 500) {
        throw new Error(M().submitFailed(resultResponse.status, sanitizeExternalText(result.text, 500)));
      }
      if (resultResponse.status === 400) return updateJob(projectDir, job, { status: 'running' });
      return updateJob(projectDir, job, {
        status: 'failed',
        error: M().submitFailed(resultResponse.status, sanitizeExternalText(result.text, 2_000)),
      });
    }
    const output = falOutput.safeParse(result.json);
    const url = output.success ? (output.data.video?.url ?? output.data.videos?.[0]?.url) : undefined;
    if (!url) {
      // 결과 원문을 남긴다 — fal 은 결과를 몇 분만 보관하므로, 모양이 달라도 사람이 파일을 찾을 수 있게.
      return updateJob(projectDir, job, {
        status: 'failed',
        error: `${M().noVideo} ${sanitizeExternalText(result.text, 2_000)}`,
      });
    }
    // 결과는 fal 에 몇 분만 남는다 — 검사·다운로드보다 URL 저장이 먼저다. 호스트가 허용 목록 밖이어도
    // 이미 돈을 낸 결과이므로 URL 을 남겨 사람이 직접 받을 수 있게 한다.
    const parsedUrl = z.string().url().safeParse(url);
    if (!parsedUrl.success) return updateJob(projectDir, job, { status: 'failed', error: `${M().noVideo} ${sanitizeExternalText(url, 500)}` });
    job = updateJob(projectDir, job, { outputUrl: url });
    try {
      assertOutputUrl(url);
    } catch (error) {
      return updateJob(projectDir, job, { status: 'failed', error: `${(error as Error).message} — ${M().manualDownload(url)}` });
    }
  }

  const asset = await downloadClip(projectDir, job);
  job = updateJob(projectDir, job, { status: 'succeeded', assetId: asset.id, error: undefined });
  return { ...job, asset };
}
