import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { formatAss, resolveCaptionStyle } from './captions.js';
import { loadAssets, loadProject, loadTimeline } from './project.js';
import type { VideoAsset } from './types.js';
import { renderMessages as M } from './render-messages.js';

/** 내레이션 아래 배경음 크기 (약 -12 dB). 덕킹 대신 고정 게인 — 설계 문서 §9 Q4. */
export const MUSIC_UNDER_NARRATION = 0.25;

function isImage(asset: VideoAsset): boolean {
  return asset.kind === 'image';
}

export interface FfmpegPlan {
  args: string[];
  outputPath: string;
  subtitlePath?: string;
}

export function buildFfmpegPlan(
  projectDir: string,
  outputPath: string,
  jobId: string,
  overwriteOutput = false,
): FfmpegPlan {
  const dir = path.resolve(projectDir);
  const project = loadProject(dir);
  const timeline = loadTimeline(dir);
  const manifest = loadAssets(dir);
  const byId = new Map(manifest.assets.map((asset) => [asset.id, asset]));
  const assets = timeline.scenes.map((scene) => {
    const asset = byId.get(scene.assetId);
    if (!asset || !asset.allowedForRendering || !existsSync(asset.path)) {
      throw new Error(M().sceneAsset(scene.assetId));
    }
    return asset;
  });

  const args: string[] = ['-nostdin', overwriteOutput ? '-y' : '-n'];
  timeline.scenes.forEach((scene, index) => {
    const asset = assets[index];
    if (isImage(asset)) args.push('-loop', '1');
    else args.push('-stream_loop', '-1');
    args.push('-t', String(scene.durationSec), '-i', asset.path);
  });

  let audioIndex: number | undefined;
  if (timeline.audioAssetId) {
    const audio = byId.get(timeline.audioAssetId);
    if (!audio || audio.kind !== 'audio' || !audio.allowedForRendering || !existsSync(audio.path)) {
      throw new Error(M().audioAsset(timeline.audioAssetId));
    }
    audioIndex = assets.length;
    args.push('-stream_loop', '-1', '-i', audio.path);
  }

  // 내레이션은 반복하지 않는다 — 배경음(audioAssetId)과 달리 한 번만 재생하고, 짧으면 무음으로 채운다.
  let narrationIndex: number | undefined;
  if (timeline.narrationAssetId) {
    const narration = byId.get(timeline.narrationAssetId);
    if (!narration || narration.kind !== 'audio' || !narration.allowedForRendering || !existsSync(narration.path)) {
      throw new Error(M().audioAsset(timeline.narrationAssetId));
    }
    narrationIndex = assets.length + (audioIndex !== undefined ? 1 : 0);
    args.push('-i', narration.path);
  }

  const filters: string[] = timeline.scenes.map((scene, index) => (
    `[${index}:v]scale=${project.settings.width}:${project.settings.height}:force_original_aspect_ratio=increase,` +
    `crop=${project.settings.width}:${project.settings.height},fps=${project.settings.fps},` +
    `trim=duration=${scene.durationSec},setpts=PTS-STARTPTS,format=yuv420p[v${index}]`
  ));
  filters.push(`${timeline.scenes.map((_, index) => `[v${index}]`).join('')}concat=n=${timeline.scenes.length}:v=1:a=0[base]`);

  const captionStyle = resolveCaptionStyle(project.settings.width, project.settings.height, timeline.captionStyle);
  const ass = formatAss(timeline, captionStyle);
  let videoLabel = '[base]';
  let subtitlePath: string | undefined;
  if (ass) {
    const relativeSubtitlePath = `render/captions-${jobId}.ass`;
    subtitlePath = path.join(dir, relativeSubtitlePath);
    writeFileSync(subtitlePath, ass, 'utf8');
    // 스타일(폰트·크기·외곽선·하이라이트)은 ASS 파일에 내장 — force_style을 쓰지 않는다.
    filters.push(`[base]subtitles=${relativeSubtitlePath}[vout]`);
    videoLabel = '[vout]';
  }

  const total = timeline.totalDurationSec;
  let audioMap: string[] = [];
  if (narrationIndex !== undefined) {
    // apad 로 무한히 늘린 뒤 atrim 으로 영상 길이에 정확히 맞춘다 — -shortest 가 영상을 자르지 않게.
    filters.push(`[${narrationIndex}:a]apad,atrim=0:${total},asetpts=PTS-STARTPTS[nar]`);
    if (audioIndex !== undefined) {
      filters.push(`[${audioIndex}:a]volume=${MUSIC_UNDER_NARRATION},atrim=0:${total},asetpts=PTS-STARTPTS[bg]`);
      filters.push('[nar][bg]amix=inputs=2:duration=first:normalize=0[aout]');
    } else {
      filters.push('[nar]anull[aout]');
    }
    audioMap = ['-map', '[aout]', '-c:a', 'aac', '-b:a', '192k'];
  } else if (audioIndex !== undefined) {
    audioMap = ['-map', `${audioIndex}:a:0`, '-c:a', 'aac', '-b:a', '192k', '-shortest'];
  }

  args.push('-filter_complex', filters.join(';'), '-map', videoLabel, ...audioMap);
  args.push(
    '-t', String(timeline.totalDurationSec),
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '20',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    outputPath,
  );
  return { args, outputPath, subtitlePath };
}
