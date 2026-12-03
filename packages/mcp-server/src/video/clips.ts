// AI 영상 클립 — fal 큐 API 로 장면 클립을 요청하고, 상태 조회 때 결과를 받아 자산으로 등록한다.
//
// 설계: docs/design/media-generation-providers.md §4.2–§5, §9 Q1.
// - 요청 기록(.jobs/clip-<uuid>.json)은 제출 **전에** 쓴다. MCP 가 재시작돼도 이어서 조회할 수 있다.
// - 같은 (장면·모델·프롬프트·이미지) 요청이 이미 진행 중이거나 결과가 애매하면 resubmit 없이는 다시 보내지 않는다.
//   fal 에는 중복 방지 키가 없어서, 눈먼 재시도가 두 번 과금되는 유일한 길이다.
// - 상태·결과 URL 은 fal 이 돌려준 값을 쓰고(경로를 직접 만들지 않는다), 호출 전마다 queue.fal.run 인지 확인한다.
//   API 키가 다른 호스트로 새면 안 된다. 결과 파일 다운로드에는 키를 붙이지 않는다.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { catalog } from '#core/lang.js';
import { fetchWithTimeout, HTTP_TRANSFER_TIMEOUT_MS } from '../lib/http.js';
import { encodePathSegment } from '../lib/url-path.js';
import { readJson, writeJsonAtomic } from './files.js';
import { loadAssets, loadProject, registerAsset } from './project.js';
import { downloadLimited, hasMp4Signature, sanitizeExternalText } from './providers.js';
import { parseFile } from './schemas.js';
import type { VideoAsset } from './types.js';

const M = catalog(
  {
    envRequired: '❌ FAL_KEY 환경변수가 필요합니다.',
    badModel: (model: string) => `모델 경로 형식이 아닙니다 (예: <owner>/<model>/<task>): ${model}`,
    unknownScene: (id: string) => `프로젝트에 없는 장면입니다: ${id}`,
    noPrompt: (id: string) => `장면에 프롬프트가 없습니다. prompt 를 넘기거나 visualPrompt 를 채우세요: ${id}`,
    badImage: (id: string) => `이미지 자산이 아니거나 파일이 없습니다: ${id}`,
    imageTooLarge: (id: string, mb: number) => `이미지가 ${mb}MB 를 넘어 업로드할 수 없습니다: ${id}`,
    imageType: (id: string) => `PNG·JPEG·WebP 이미지만 보낼 수 있습니다: ${id}`,
    duplicate: (sceneId: string, jobId: string, status: string) =>
      `같은 장면·모델·프롬프트 요청이 이미 있습니다 (${jobId}, ${status}). 두 번 과금될 수 있어 다시 보내지 않았습니다. ` +
      `video_clip_status 로 먼저 확인하고, 그래도 새로 만들려면 resubmit=true 로 부르세요. 장면: ${sceneId}`,
    submitFailed: (status: number, message: string) => `fal 요청 실패 (${status}): ${message}`,
    submitUnclear: 'fal 이 요청을 받았는지 알 수 없습니다. fal 대시보드에서 확인한 뒤에만 resubmit=true 로 다시 보내세요.',
    badQueueUrl: (url: string) => `fal 큐 주소가 아닙니다: ${url}`,
    badResponse: 'fal 응답 형식이 예상과 다릅니다.',
    jobNotFound: (id: string) => `클립 요청 기록이 없습니다: ${id}`,
    pending: '제출 결과를 확인하지 못한 요청입니다. fal 대시보드에서 확인한 뒤 필요하면 resubmit=true 로 다시 보내세요.',
    notFound: 'fal 에서 요청을 찾을 수 없습니다 (만료됐거나 다른 계정).',
    noVideo: 'fal 결과에 영상 URL 이 없습니다.',
    badOutputUrl: (host: string) => `허용되지 않은 결과 파일 주소입니다: ${host}`,
    noLocation: '리디렉션 응답에 Location 헤더가 없습니다.',
    tooManyRedirects: '결과 파일 리디렉션이 3회를 넘었습니다.',
    downloadFailed: (status: number) => `결과 파일 다운로드 실패 (${status})`,
    notMp4: '결과 파일이 MP4 가 아닙니다.',
    license: (model: string) => `fal-hosted model output (${model}); use subject to fal and the model provider's terms`,
    costUnknown: '알 수 없음 — fal 모델 페이지의 가격을 확인하세요',
    acceptedUnusable: (id: string) => `fal 이 요청을 받았습니다 (request_id ${id}). 다시 보내면 두 번 과금됩니다 — 결과는 fal 대시보드에서 이 id 로 확인하세요.`,
    manualDownload: (url: string) => `결과는 이미 만들어졌습니다. 파일을 직접 받아 video_add_local_asset 로 등록하세요: ${url}`,
  },
  {
    envRequired: '❌ The FAL_KEY environment variable is required.',
    badModel: (model: string) => `Not a model path (e.g. <owner>/<model>/<task>): ${model}`,
    unknownScene: (id: string) => `Scene not in the project: ${id}`,
    noPrompt: (id: string) => `The scene has no prompt. Pass prompt or fill visualPrompt: ${id}`,
    badImage: (id: string) => `Not an image asset, or its file is missing: ${id}`,
    imageTooLarge: (id: string, mb: number) => `The image is over ${mb}MB and cannot be uploaded: ${id}`,
    imageType: (id: string) => `Only PNG, JPEG, and WebP images can be sent: ${id}`,
    duplicate: (sceneId: string, jobId: string, status: string) =>
      `A request for the same scene, model, and prompt already exists (${jobId}, ${status}). Not sent again, since that could charge twice. ` +
      `Check it with video_clip_status first; to make a new one anyway, call with resubmit=true. Scene: ${sceneId}`,
    submitFailed: (status: number, message: string) => `fal request failed (${status}): ${message}`,
    submitUnclear: 'It is unknown whether fal received the request. Resend with resubmit=true only after checking the fal dashboard.',
    badQueueUrl: (url: string) => `Not a fal queue URL: ${url}`,
    badResponse: 'The fal response has an unexpected shape.',
    jobNotFound: (id: string) => `No clip request record: ${id}`,
    pending: 'The submit result was never confirmed. Check the fal dashboard, then resend with resubmit=true if needed.',
    notFound: 'fal cannot find the request (expired, or another account).',
    noVideo: 'The fal result has no video URL.',
    badOutputUrl: (host: string) => `Output file URL not allowed: ${host}`,
    noLocation: 'The redirect response has no Location header.',
    tooManyRedirects: 'Output file redirects exceeded 3.',
    downloadFailed: (status: number) => `Output file download failed (${status})`,
    notMp4: 'The output file is not an MP4.',
    license: (model: string) => `fal-hosted model output (${model}); use subject to fal and the model provider's terms`,
    costUnknown: 'unknown — check the price on the fal model page',
    acceptedUnusable: (id: string) => `fal accepted the request (request_id ${id}). Sending it again would charge twice — find the result in the fal dashboard by this id.`,
    manualDownload: (url: string) => `The result was already generated. Download it yourself and register it with video_add_local_asset: ${url}`,
  },
);

const QUEUE_ORIGIN = 'https://queue.fal.run';
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_CLIP_BYTES = 200 * 1024 * 1024;
export const FAL_MODEL = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*){1,5}$/;
const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

export const clipJobSchema = z.object({
  id: z.string().uuid(),
  kind: z.literal('clip'),
  provider: z.literal('fal'),
  model: z.string().regex(FAL_MODEL),
  sceneId: z.string().min(1).max(100),
  prompt: z.string().min(1).max(10_000),
  promptHash: z.string().regex(/^[a-f0-9]{64}$/),
  imageAssetId: z.string().max(200).optional(),
  imageSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  durationSec: z.number().int().positive().max(60),
  aspectRatio: z.string().max(10),
  status: z.enum(['pending', 'submitted', 'running', 'succeeded', 'failed']),
  providerRequestId: z.string().max(200).optional(),
  statusUrl: z.string().url().optional(),
  responseUrl: z.string().url().optional(),
  outputUrl: z.string().url().optional(),
  assetId: z.string().max(200).optional(),
  error: z.string().max(5_000).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ClipJob = z.infer<typeof clipJobSchema>;

function apiKey(): string {
  const value = process.env.FAL_KEY?.trim();
  if (!value) throw new Error(M().envRequired);
  return value;
}

function jobsDir(projectDir: string): string {
  return path.join(path.resolve(projectDir), '.jobs');
}

function clipJobPath(projectDir: string, jobId: string): string {
  return path.join(jobsDir(projectDir), `clip-${jobId}.json`);
}

function saveJob(projectDir: string, job: ClipJob): ClipJob {
  mkdirSync(jobsDir(projectDir), { recursive: true });
  writeJsonAtomic(clipJobPath(projectDir, job.id), job);
  return job;
}

function updateJob(projectDir: string, job: ClipJob, patch: Partial<ClipJob>): ClipJob {
  return saveJob(projectDir, { ...job, ...patch, updatedAt: new Date().toISOString() });
}

function loadJob(projectDir: string, jobId: string): ClipJob {
  const filePath = clipJobPath(projectDir, jobId);
  if (!existsSync(filePath)) throw new Error(M().jobNotFound(jobId));
  return parseFile(clipJobSchema, readJson(filePath), filePath);
}

function listJobs(projectDir: string): ClipJob[] {
  const dir = jobsDir(projectDir);
  if (!existsSync(dir)) return [];
  const jobs: ClipJob[] = [];
  for (const name of readdirSync(dir)) {
    if (!/^clip-[0-9a-f-]{36}\.json$/.test(name)) continue;
    const parsed = clipJobSchema.safeParse(readJson(path.join(dir, name)));
    // 손상된 기록은 중복 검사에서만 빠진다 — 상태 조회는 loadJob 이 같은 파일을 엄격하게 읽어 오류를 낸다.
    if (parsed.success) jobs.push(parsed.data);
  }
  return jobs;
}

/** fal 이 돌려준 큐 URL 만 키와 함께 호출한다. */
export function assertQueueUrl(value: string): URL {
  const url = new URL(value);
  if (url.origin !== QUEUE_ORIGIN) throw new Error(M().badQueueUrl(sanitizeExternalText(value, 200)));
  return url;
}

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

// ── plan (preview and submit share it) ────────────────────────────────────

export interface ClipSceneInput {
  sceneId: string;
  prompt?: string;
  imageAssetId?: string;
  durationSec?: number;
}

export interface GenerateClipInput {
  projectDir: string;
  provider?: 'fal';
  model: string;
  scenes: ClipSceneInput[];
  input?: Record<string, string | number | boolean>;
  resubmit?: boolean;
}

interface PlannedClip {
  sceneId: string;
  prompt: string;
  promptHash: string;
  durationSec: number;
  aspectRatio: string;
  image?: { assetId: string; path: string; bytes: number; sha256: string; mime: string };
  duplicateOf?: { jobId: string; status: string };
}

export function planClips(input: GenerateClipInput) {
  if (!FAL_MODEL.test(input.model)) throw new Error(M().badModel(input.model));
  const project = loadProject(input.projectDir);
  const assets = new Map(loadAssets(input.projectDir).assets.map((asset) => [asset.id, asset]));
  const scenes = new Map(project.scenes.map((scene) => [scene.id, scene]));
  // 실패했어도 결과 URL 이 남은 요청은 이미 돈을 낸 것이다 — 다시 만들면 두 번 과금된다.
  const existing = listJobs(input.projectDir).filter((job) => job.status !== 'failed' || job.outputUrl);

  const clips: PlannedClip[] = input.scenes.map((requested) => {
    const scene = scenes.get(requested.sceneId);
    if (!scene) throw new Error(M().unknownScene(requested.sceneId));
    const prompt = (requested.prompt ?? scene.visualPrompt).trim();
    if (!prompt) throw new Error(M().noPrompt(requested.sceneId));
    let image: PlannedClip['image'];
    if (requested.imageAssetId) {
      const asset = assets.get(requested.imageAssetId);
      if (!asset || asset.kind !== 'image' || !existsSync(asset.path)) throw new Error(M().badImage(requested.imageAssetId));
      const mime = IMAGE_MIME[path.extname(asset.path).toLowerCase()];
      if (!mime) throw new Error(M().imageType(requested.imageAssetId));
      const bytes = statSync(asset.path).size;
      if (bytes > MAX_IMAGE_BYTES) throw new Error(M().imageTooLarge(requested.imageAssetId, MAX_IMAGE_BYTES / 1024 / 1024));
      image = { assetId: asset.id, path: asset.path, bytes, sha256: asset.sha256, mime };
    }
    // 정수 초 — fal 영상 모델은 대부분 정수 길이만 받는다. 모델별 형식은 input 으로 덮어쓴다.
    const durationSec = Math.min(60, Math.max(1, Math.round(requested.durationSec ?? scene.durationSec)));
    const promptHash = createHash('sha256').update(prompt).digest('hex');
    const dup = existing.find((job) => job.sceneId === scene.id && job.model === input.model &&
      job.promptHash === promptHash && job.imageSha256 === image?.sha256);
    return {
      sceneId: scene.id,
      prompt,
      promptHash,
      durationSec,
      aspectRatio: project.settings.aspectRatio,
      image,
      duplicateOf: dup ? { jobId: dup.id, status: dup.status } : undefined,
    };
  });
  return { provider: 'fal' as const, model: input.model, clips };
}

/** 미리보기 — 네트워크 호출 없음. 업로드되는 로컬 파일과 중복 요청을 드러낸다. */
export function previewClips(input: GenerateClipInput) {
  const plan = planClips(input);
  return {
    confirmed: false,
    action: 'generate_clip',
    provider: plan.provider,
    model: plan.model,
    estimatedCost: M().costUnknown,
    clips: plan.clips.map((clip) => ({
      sceneId: clip.sceneId,
      prompt: clip.prompt,
      durationSec: clip.durationSec,
      aspectRatio: clip.aspectRatio,
      uploadsLocalFile: clip.image ? { path: clip.image.path, bytes: clip.image.bytes, to: 'fal' } : undefined,
      duplicateOf: clip.duplicateOf,
    })),
    extraInput: input.input,
  };
}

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

const queueStatus = z.object({
  status: z.string().optional(),
  request_id: z.string().optional(),
  status_url: z.string().optional(),
  response_url: z.string().optional(),
  error: z.string().nullish(),
  error_type: z.string().nullish(),
});

async function readBody(response: Response): Promise<{ text: string; json: unknown }> {
  const text = await response.text();
  try {
    return { text, json: JSON.parse(text) as unknown };
  } catch {
    // 오류 응답은 HTML·평문일 수 있다 — 본문 텍스트로 메시지를 만들고 JSON 형식 검사는 호출부가 한다.
    return { text, json: undefined };
  }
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
    try {
      response = await fetchWithTimeout(submitUrl, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: `Key ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(requestBody(clip, input.input)),
      });
    } catch (error) {
      // 응답 전 실패 — fal 이 받았는지 모른다. pending 으로 남겨 중복 제출을 막고, 남은 장면은 보내지 않는다.
      job = updateJob(input.projectDir, job, { error: `${M().submitUnclear} (${sanitizeExternalText((error as Error).message, 300)})` });
      results.push({ sceneId: clip.sceneId, clipJobId: job.id, status: job.status, error: job.error });
      break;
    }
    const { text, json } = await readBody(response);
    if (!response.ok) {
      const message = M().submitFailed(response.status, sanitizeExternalText(text, 500));
      // 4xx 는 받지 않은 요청이다(과금 없음). 5xx 는 처리 여부를 모르므로 pending 으로 남긴다.
      job = updateJob(input.projectDir, job, response.status < 500
        ? { status: 'failed', error: message }
        : { error: `${message} — ${M().submitUnclear}` });
      results.push({ sceneId: clip.sceneId, clipJobId: job.id, status: job.status, error: job.error });
      if (response.status >= 500) break;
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
      providerRequestId: data.request_id,
      statusUrl: data.status_url,
      responseUrl: data.response_url,
      error: undefined,
    });
    results.push({ sceneId: clip.sceneId, clipJobId: job.id, status: job.status });
  }
  return { provider: 'fal', model: input.model, jobs: results, next: 'video_clip_status' };
}

// ── status + download ─────────────────────────────────────────────────────

const falOutput = z.object({
  video: z.object({ url: z.string() }).optional(),
  videos: z.array(z.object({ url: z.string() })).optional(),
});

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

async function downloadClip(projectDir: string, job: ClipJob): Promise<VideoAsset> {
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
    const resultResponse = await fetchWithTimeout(assertQueueUrl(job.responseUrl!), { redirect: 'error', headers: auth });
    const result = await readBody(resultResponse);
    if (!resultResponse.ok) {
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

export const __testing = { requestBody, listJobs, clipJobPath };
