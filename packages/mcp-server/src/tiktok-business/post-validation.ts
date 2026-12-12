import { createHash } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { validateVideo } from '../video/render.js';
import type { PlanVideoPostInput, TikTokVideoSettings, VideoFacts } from './types.js';
import { postingMessages as M } from './posting-messages.js';

const MAX_FILE_BYTES = 1024 * 1024 * 1024;

export function assertHttpsUrl(value: string, field: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(M().invalidHttps(field));
  }
  if (url.protocol !== 'https:') throw new Error(M().notHttps(field));
}

export function countMentions(caption: string): number {
  return caption.match(/(^|\s)@[\p{L}\p{N}._]+/gu)?.length ?? 0;
}

export function assertCaption(caption: string): void {
  if (caption.length > 2_200) throw new Error(M().captionLength);
  if (countMentions(caption) > 30) throw new Error(M().mentions);
}

function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

export function fpsValue(value: unknown): number {
  if (typeof value !== 'string') return numberValue(value);
  const [numerator, denominator = '1'] = value.split('/');
  const den = Number(denominator);
  return den ? Number(numerator) / den : NaN;
}

function factsFromValidation(
  sourceFilePath: string,
  validation: Awaited<ReturnType<typeof validateVideo>>,
): VideoFacts {
  const stream = validation.streams.find((item) =>
    typeof item === 'object' && item !== null && (item as Record<string, unknown>).codec_type === 'video',
  ) as Record<string, unknown> | undefined;
  const format = validation.format as Record<string, unknown>;
  if (!stream) throw new Error(M().noVideoStream);
  const facts: VideoFacts = {
    sizeBytes: statSync(sourceFilePath).size,
    width: numberValue(stream.width),
    height: numberValue(stream.height),
    durationSec: numberValue(format.duration),
    fps: fpsValue(stream.r_frame_rate),
    format: typeof format.format_name === 'string' ? format.format_name : undefined,
    codec: typeof stream.codec_name === 'string' ? stream.codec_name : undefined,
  };
  if (![facts.sizeBytes, facts.width, facts.height, facts.durationSec, facts.fps].every(Number.isFinite)) {
    throw new Error(M().noMetadata);
  }
  return facts;
}

export function assertVideoFacts(facts: VideoFacts, settings: TikTokVideoSettings): void {
  if (facts.sizeBytes <= 0 || facts.sizeBytes > MAX_FILE_BYTES) throw new Error(M().size);
  if (facts.durationSec < 3 || facts.durationSec > 600) throw new Error(M().duration);
  const accountMax = Number(settings.max_video_post_duration_sec);
  if (Number.isFinite(accountMax) && facts.durationSec > accountMax) {
    throw new Error(M().accountMax(facts.durationSec.toFixed(1), accountMax));
  }
  if (facts.width < 360 || facts.height < 360) throw new Error(M().dimensions);
  if (facts.fps < 23 || facts.fps > 60) throw new Error(M().fps);
}

export function assertThumbnailOffset(thumbnailOffsetMs: number | undefined, durationSec: number): void {
  if (thumbnailOffsetMs !== undefined && thumbnailOffsetMs > durationSec * 1000) {
    throw new Error(M().thumbnailOffset);
  }
}

export function assertSourceFile(sourceFilePath: string): void {
  if (!path.isAbsolute(sourceFilePath) || !existsSync(sourceFilePath)) {
    throw new Error(M().sourcePath);
  }
  const stat = statSync(sourceFilePath);
  if (!stat.isFile()) throw new Error(M().sourceNotFile);
  const ext = path.extname(sourceFilePath).toLowerCase();
  if (!['.mp4', '.mov', '.webm'].includes(ext)) {
    throw new Error(M().formats);
  }
}

async function sha256File(filePath: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function inspectVideo(input: PlanVideoPostInput, settings: TikTokVideoSettings) {
  const validation = await validateVideo(input.sourceFilePath, input.ffmpegPath);
  const facts = factsFromValidation(input.sourceFilePath, validation);
  assertVideoFacts(facts, settings);
  assertThumbnailOffset(input.thumbnailOffsetMs, facts.durationSec);
  return { facts, contentHash: await sha256File(input.sourceFilePath) };
}
