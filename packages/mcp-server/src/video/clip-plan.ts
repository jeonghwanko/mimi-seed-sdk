import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { FAL_MODEL, listJobs } from './clip-jobs.js';
import { loadAssets, loadProject } from './project.js';
import { clipMessages as M } from './clip-messages.js';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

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

export interface PlannedClip {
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
  // Generation can be billable even if delivery fails. Older records only have the output URL.
  const existing = listJobs(input.projectDir).filter((job) =>
    job.status !== 'failed' || job.generationComplete || job.outputUrl);

  const seen = new Set<string>();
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
    // resubmit acknowledges a previous job. Repeated entries in this batch still cost twice.
    const identity = JSON.stringify([scene.id, promptHash, image?.sha256]);
    if (seen.has(identity)) throw new Error(M().duplicateScene(scene.id));
    seen.add(identity);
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
