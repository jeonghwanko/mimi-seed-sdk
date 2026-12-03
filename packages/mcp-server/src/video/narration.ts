// 내레이션 — 스토리보드 장면별 음성을 만들고, 장면 길이에 맞춰 한 트랙으로 합친다.
// 엔진: ElevenLabs (유료, 키 필요) 또는 Windows 기본 목소리 (무료, 키 없음, Windows 전용 — windows-voice.ts).
//
// 설계: docs/design/media-generation-providers.md §4.1.
// - 길이 기준은 스토리보드다. 음성이 장면보다 길면 늘이거나 자르지 않고 overruns 로 돌려준다.
// - 장면 음성은 (voiceId, modelId, text) 해시로 캐시한다. 이미 돈을 낸 장면은 다시 요청하지 않는다.
// - 키(ELEVENLABS_API_KEY)는 api.elevenlabs.io 에만 보낸다. 리디렉션은 따라가지 않는다.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { catalog } from '#core/lang.js';
import { fetchWithTimeout } from '../lib/http.js';
import { encodePathSegment } from '../lib/url-path.js';
import { readJson, writeJsonAtomic } from './files.js';
import { loadProject, registerAsset } from './project.js';
import { sanitizeExternalText } from './providers.js';
import { runFfmpeg } from './render.js';
import type { VideoAsset } from './types.js';
import { listWindowsVoices, speakToWav, WINDOWS_VOICE } from './windows-voice.js';

const M = catalog(
  {
    envRequired: '❌ ELEVENLABS_API_KEY 환경변수가 필요합니다.',
    apiFailed: (status: number, message: string) => `ElevenLabs 요청 실패 (${status}): ${message}`,
    badResponse: 'ElevenLabs 응답 형식이 예상과 다릅니다.',
    badAudio: 'ElevenLabs 응답이 유효한 20MB 이하 MP3가 아닙니다.',
    noAlignment: 'ElevenLabs 응답에 음성 타이밍(alignment)이 없어 길이를 잴 수 없습니다.',
    noNarration: '내레이션 문구가 있는 장면이 없습니다. video_save_plan 의 scenes[].narration 을 채우세요.',
    license: 'ElevenLabs generated output; commercial use depends on the ElevenLabs plan and terms',
    windowsLicense: 'Generated locally with a Windows built-in voice (System.Speech); check the Windows license terms before commercial use',
    voiceRequired: '❌ ElevenLabs 엔진은 voiceId 가 필요합니다. video_list_voices 로 고르세요.',
    badVoice: (engine: string) => `❌ ${engine} 엔진에 맞지 않는 voiceId 입니다. video_list_voices 로 고르세요.`,
    next: 'video_build_timeline 에 narrationAssetId 로 넘기세요. 타임라인 장면 길이는 프로젝트 장면 길이와 같게 두세요.',
  },
  {
    envRequired: '❌ The ELEVENLABS_API_KEY environment variable is required.',
    apiFailed: (status: number, message: string) => `ElevenLabs request failed (${status}): ${message}`,
    badResponse: 'The ElevenLabs response has an unexpected shape.',
    badAudio: 'The ElevenLabs response is not a valid MP3 of 20MB or less.',
    noAlignment: 'The ElevenLabs response has no timing (alignment), so its length cannot be measured.',
    noNarration: 'No scene has narration text. Fill scenes[].narration with video_save_plan.',
    license: 'ElevenLabs generated output; commercial use depends on the ElevenLabs plan and terms',
    windowsLicense: 'Generated locally with a Windows built-in voice (System.Speech); check the Windows license terms before commercial use',
    voiceRequired: '❌ The ElevenLabs engine needs a voiceId. Pick one with video_list_voices.',
    badVoice: (engine: string) => `❌ That voiceId does not fit the ${engine} engine. Pick one with video_list_voices.`,
    next: 'Pass it to video_build_timeline as narrationAssetId. Keep the timeline scene durations equal to the project scenes.',
  },
);

const API = 'https://api.elevenlabs.io';
export const DEFAULT_TTS_MODEL = 'eleven_multilingual_v2';
const OUTPUT_FORMAT = 'mp3_44100_128';
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
/** 음성이 장면보다 이만큼까지 길어도 허용한다 — 문장 끝 숨소리 정도. */
const OVERRUN_TOLERANCE_SEC = 0.05;

export const VOICE_ID = /^[A-Za-z0-9]{1,64}$/;
export const TTS_MODEL_ID = /^[a-z0-9_]{1,64}$/;

/** elevenlabs: 유료·키 필요 · windows: 이 컴퓨터의 기본 목소리 (무료, 키 없음, Windows 전용) */
export const NARRATION_ENGINES = ['elevenlabs', 'windows'] as const;
export type NarrationEngine = (typeof NARRATION_ENGINES)[number];

function apiKey(): string {
  const value = process.env.ELEVENLABS_API_KEY?.trim();
  if (!value) throw new Error(M().envRequired);
  return value;
}

async function callElevenLabs(url: string, init: RequestInit): Promise<unknown> {
  const response = await fetchWithTimeout(url, {
    ...init,
    // 키를 다른 호스트로 들고 가지 않게 리디렉션은 실패로 본다.
    redirect: 'error',
    headers: { 'xi-api-key': apiKey(), Accept: 'application/json', ...(init.headers ?? {}) },
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(M().apiFailed(response.status, sanitizeExternalText(text, 500)));
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(M().badResponse, { cause: error });
  }
}

// ── voices ────────────────────────────────────────────────────────────────

const voicesResponse = z.object({
  voices: z.array(z.object({
    voice_id: z.string(),
    name: z.string().nullish(),
    category: z.string().nullish(),
    labels: z.record(z.string(), z.string()).nullish(),
    description: z.string().nullish(),
    preview_url: z.string().nullish(),
  })),
  has_more: z.boolean().optional(),
  next_page_token: z.string().nullish(),
});

export interface ListVoicesInput {
  engine?: NarrationEngine;
  search?: string;
  pageSize?: number;
  nextPageToken?: string;
}

export async function listVoices(input: ListVoicesInput) {
  if (input.engine === 'windows') {
    const needle = input.search?.toLowerCase();
    const voices = (await listWindowsVoices())
      .filter((v) => !needle || `${v.name} ${v.culture} ${v.gender}`.toLowerCase().includes(needle));
    return { engine: 'windows' as const, voices, hasMore: false };
  }
  const params = new URLSearchParams({ page_size: String(input.pageSize ?? 30) });
  if (input.search) params.set('search', input.search);
  if (input.nextPageToken) params.set('next_page_token', input.nextPageToken);
  const parsed = voicesResponse.safeParse(await callElevenLabs(`${API}/v2/voices?${params}`, { method: 'GET' }));
  if (!parsed.success) throw new Error(M().badResponse);
  return {
    voices: parsed.data.voices.map((voice) => ({
      voiceId: voice.voice_id,
      name: sanitizeExternalText(voice.name ?? '', 200),
      category: voice.category ?? undefined,
      labels: Object.fromEntries(Object.entries(voice.labels ?? {})
        .slice(0, 20)
        .map(([key, value]) => [sanitizeExternalText(key, 50), sanitizeExternalText(value, 100)])),
      description: voice.description ? sanitizeExternalText(voice.description, 500) : undefined,
      previewUrl: voice.preview_url ?? undefined,
    })),
    hasMore: parsed.data.has_more ?? false,
    nextPageToken: parsed.data.next_page_token ?? undefined,
    untrustedExternalText: true,
  };
}

// ── narration ─────────────────────────────────────────────────────────────

export interface NarrationInput {
  projectDir: string;
  /** 생략하면 elevenlabs */
  engine?: NarrationEngine;
  /** elevenlabs 는 필수. windows 는 생략하면 프로젝트 언어에 맞는 첫 목소리 */
  voiceId?: string;
  modelId?: string;
}

export interface NarrationSegmentPlan {
  sceneId: string;
  sceneSec: number;
  text: string;
  characters: number;
  cached: boolean;
  audioPath: string;
  metaPath: string;
}

const cacheMeta = z.object({ speechSec: z.number().finite().nonnegative(), voice: z.string().optional() });

function cacheDir(projectDir: string): string {
  return path.join(path.resolve(projectDir), 'assets', 'generated', 'narration-cache');
}

/**
 * 네트워크 없이 계획만 세운다 — 미리보기와 실행이 같은 장면 선택·캐시 판단을 쓰게.
 * 과금 근거는 캐시되지 않은 장면의 글자 수다 (ElevenLabs 는 글자 수로 과금한다).
 */
export function planNarration(input: NarrationInput) {
  const project = loadProject(input.projectDir);
  const engine: NarrationEngine = input.engine ?? 'elevenlabs';
  if (engine === 'elevenlabs') {
    if (!input.voiceId) throw new Error(M().voiceRequired);
    if (!VOICE_ID.test(input.voiceId)) throw new Error(M().badVoice(engine));
  } else if (input.voiceId && !WINDOWS_VOICE.test(input.voiceId)) {
    throw new Error(M().badVoice(engine));
  }
  // windows 는 모델이 없다. 목소리를 고르지 않았으면 '언어로 고름' 을 캐시 열쇠에 넣는다.
  const modelId = engine === 'windows' ? 'system-speech' : input.modelId ?? DEFAULT_TTS_MODEL;
  const voiceId = input.voiceId ?? (engine === 'windows' ? `auto:${project.language}` : '');
  const extension = engine === 'windows' ? 'wav' : 'mp3';
  const segments: NarrationSegmentPlan[] = [];
  for (const scene of project.scenes) {
    const text = scene.narration.trim();
    if (!text) continue;
    // elevenlabs 는 예전 캐시 열쇠를 그대로 둔다 (이미 돈 낸 장면을 다시 요청하지 않게)
    const key = engine === 'elevenlabs' ? [voiceId, modelId, text] : [engine, voiceId, modelId, text];
    const hash = createHash('sha256').update(JSON.stringify(key)).digest('hex');
    const audioPath = path.join(cacheDir(input.projectDir), `${hash}.${extension}`);
    const metaPath = path.join(cacheDir(input.projectDir), `${hash}.json`);
    segments.push({
      sceneId: scene.id,
      sceneSec: scene.durationSec,
      text,
      characters: [...text].length,
      cached: existsSync(audioPath) && existsSync(metaPath),
      audioPath,
      metaPath,
    });
  }
  if (segments.length === 0) throw new Error(M().noNarration);
  return {
    engine,
    voiceId,
    modelId,
    language: project.language,
    segments,
    // Windows 목소리는 돈이 들지 않는다
    billableCharacters: engine === 'windows'
      ? 0
      : segments.filter((s) => !s.cached).reduce((sum, s) => sum + s.characters, 0),
    cachedScenes: segments.filter((s) => s.cached).length,
  };
}

const timestampsResponse = z.object({
  audio_base64: z.string().min(1),
  alignment: z.object({ character_end_times_seconds: z.array(z.number()) }).nullish(),
  normalized_alignment: z.object({ character_end_times_seconds: z.array(z.number()) }).nullish(),
});

/** MP3 = ID3 태그 또는 MPEG 프레임 동기 (0xFFE). */
export function hasMp3Signature(bytes: Buffer): boolean {
  if (bytes.length < 3) return false;
  if (bytes.subarray(0, 3).toString('ascii') === 'ID3') return true;
  return bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
}

/** 응답에서 음성 길이(마지막 글자의 끝 시각)를 뽑는다. */
export function speechSecondsFrom(body: unknown): { bytes: Buffer; speechSec: number } {
  const parsed = timestampsResponse.safeParse(body);
  if (!parsed.success) throw new Error(M().badResponse);
  const bytes = Buffer.from(parsed.data.audio_base64, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_AUDIO_BYTES || !hasMp3Signature(bytes)) throw new Error(M().badAudio);
  const ends = parsed.data.alignment?.character_end_times_seconds
    ?? parsed.data.normalized_alignment?.character_end_times_seconds;
  if (!ends?.length) throw new Error(M().noAlignment);
  return { bytes, speechSec: Math.max(...ends) };
}

function writeFileAtomic(destination: string, bytes: Buffer): void {
  const temp = `${destination}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, bytes, { flag: 'wx' });
    renameSync(temp, destination);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // 임시 파일이 만들어지기 전에 실패했을 수 있다 — 원래 오류를 그대로 던진다.
    }
    throw error;
  }
}

async function synthesize(segment: NarrationSegmentPlan, voiceId: string, modelId: string): Promise<number> {
  const url = `${API}/v1/text-to-speech/${encodePathSegment(voiceId)}/with-timestamps?output_format=${OUTPUT_FORMAT}`;
  const body = await callElevenLabs(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: segment.text, model_id: modelId }),
  });
  const { bytes, speechSec } = speechSecondsFrom(body);
  mkdirSync(path.dirname(segment.audioPath), { recursive: true });
  writeFileAtomic(segment.audioPath, bytes);
  // 메타는 오디오 다음에 쓴다 — 둘 다 있어야 캐시로 인정되므로, 중간에 죽으면 다음 호출이 다시 만든다.
  writeJsonAtomic(segment.metaPath, { speechSec });
  return speechSec;
}

/**
 * 장면별 음성을 장면 길이만큼 무음으로 채워 이어 붙이는 FFmpeg 인자.
 * 내레이션이 없는 장면은 anullsrc 무음으로 자리를 채운다.
 */
export function buildNarrationMixArgs(
  scenes: Array<{ sceneSec: number; audioPath?: string }>,
  outputPath: string,
): string[] {
  const inputs: string[] = [];
  const filters: string[] = [];
  let inputIndex = 0;
  scenes.forEach((scene, index) => {
    if (scene.audioPath) {
      inputs.push('-i', scene.audioPath);
      filters.push(
        `[${inputIndex}:a]aformat=sample_rates=44100:channel_layouts=stereo,apad,` +
        `atrim=0:${scene.sceneSec},asetpts=PTS-STARTPTS[s${index}]`,
      );
      inputIndex += 1;
    } else {
      filters.push(`anullsrc=r=44100:cl=stereo,atrim=0:${scene.sceneSec},asetpts=PTS-STARTPTS[s${index}]`);
    }
  });
  filters.push(`${scenes.map((_, index) => `[s${index}]`).join('')}concat=n=${scenes.length}:v=0:a=1[out]`);
  return [...inputs, '-filter_complex', filters.join(';'), '-map', '[out]', '-c:a', 'aac', '-b:a', '192k', outputPath];
}

export async function generateNarration(input: NarrationInput) {
  const plan = planNarration(input);
  const project = loadProject(input.projectDir);

  const usedVoices = new Set<string>();
  const speech = new Map<string, number>();
  const results: Array<{ sceneId: string; speechSec: number; sceneSec: number; cached: boolean }> = [];
  for (const segment of plan.segments) {
    let speechSec: number;
    if (segment.cached) {
      const meta = cacheMeta.parse(readJson(segment.metaPath));
      speechSec = meta.speechSec;
      if (meta.voice) usedVoices.add(meta.voice);
    } else if (plan.engine === 'windows') {
      const made = await speakToWav(segment.text, segment.audioPath, {
        voice: input.voiceId,
        lang: plan.language,
      });
      speechSec = made.speechSec;
      if (made.voice) usedVoices.add(made.voice);
      writeJsonAtomic(segment.metaPath, { speechSec, voice: made.voice });
    } else {
      speechSec = await synthesize(segment, plan.voiceId, plan.modelId);
    }
    speech.set(segment.sceneId, speechSec);
    results.push({ sceneId: segment.sceneId, speechSec, sceneSec: segment.sceneSec, cached: segment.cached });
  }

  const overruns = results.filter((r) => r.speechSec > r.sceneSec + OVERRUN_TOLERANCE_SEC);
  if (overruns.length) {
    // 스토리보드가 기준이다 — 자르거나 늘리지 않고 에이전트가 문구나 장면 길이를 고치게 한다.
    return { registered: false as const, overruns, segments: results };
  }

  const bySceneId = new Map(plan.segments.map((s) => [s.sceneId, s]));
  const id = `narration-${randomUUID()}`;
  const outputPath = path.join(path.resolve(input.projectDir), 'assets', 'generated', `${id}.m4a`);
  mkdirSync(path.dirname(outputPath), { recursive: true });
  // 내레이션이 없는 장면도 자리를 무음으로 채워야 트랙 전체가 영상 장면 경계와 맞는다.
  const args = buildNarrationMixArgs(project.scenes.map((scene) => ({
    sceneSec: scene.durationSec,
    audioPath: speech.has(scene.id) ? bySceneId.get(scene.id)?.audioPath : undefined,
  })), outputPath);
  await runFfmpeg(args, path.resolve(input.projectDir));

  const asset: VideoAsset = registerAsset(input.projectDir, {
    id,
    kind: 'audio',
    sourceType: 'generated',
    path: outputPath,
    license: plan.engine === 'windows' ? M().windowsLicense : M().license,
    attribution: plan.engine === 'windows'
      ? `Windows voice ${[...usedVoices].join(', ') || plan.voiceId}`
      : `ElevenLabs voice ${plan.voiceId}`,
    allowedForRendering: true,
    provider: plan.engine === 'windows' ? 'windows:system-speech' : `elevenlabs:${plan.modelId}`,
    prompt: plan.segments.map((s) => `[${s.sceneId}] ${s.text}`).join('\n'),
  });
  return {
    registered: true as const,
    asset,
    totalDurationSec: project.scenes.reduce((sum, scene) => sum + scene.durationSec, 0),
    segments: results,
    next: M().next,
  };
}
