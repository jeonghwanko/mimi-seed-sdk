import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import path from 'node:path';
import { catalog } from '#core/lang.js';
import { parseJsonResponse, requireApiKey, AI_MODEL } from '../ai/client.js';
import { readJson, requireAbsolutePath, writeJsonAtomic } from './files.js';
import { assetManifestSchema, assetSchema, parseFile, projectSchema, timelineSchema } from './schemas.js';
import type {
  VideoAspectRatio,
  VideoAsset,
  VideoAssetKind,
  VideoAssetManifest,
  VideoAssetSource,
  VideoCaptionStyle,
  VideoProject,
  VideoScenePlan,
  VideoTimeline,
  VideoTimelineScene,
} from './types.js';

const PROJECT_FILE = 'project.json';
const ASSET_FILE = 'assets.json';
const TIMELINE_FILE = 'timeline.json';

const M = catalog(
  {
    noScenes: 'AI가 유효한 장면 목록을 만들지 못했습니다. 다시 시도하세요.',
    projectExists: (projectPath: string) => `이미 영상 프로젝트가 있습니다: ${projectPath}\noverwrite=true로 명시해야 덮어씁니다.`,
    aiProjectLabel: 'AI가 생성한 영상 프로젝트',
    agentProjectLabel: '에이전트가 작성한 영상 프로젝트',
    projectNotFound: (filePath: string) => `영상 프로젝트를 찾을 수 없습니다: ${filePath}`,
    assetsMismatch: 'assets.json이 현재 project.json과 다른 프로젝트에 속합니다. 프로젝트를 다시 계획하거나 자산 매니페스트를 복구하세요.',
    assetPathInvalid: (p: string) => `자산 파일은 존재하는 절대경로여야 합니다: ${p}`,
    assetLabel: '등록할 영상 자산',
    filePathInvalid: 'filePath는 존재하는 절대경로여야 합니다.',
    noTimelineScenes: '타임라인에는 장면이 한 개 이상 필요합니다.',
    unknownAsset: (id: string) => `등록되지 않은 assetId입니다: ${id}`,
    notRenderable: (id: string) => `렌더링이 허용되지 않은 자산입니다: ${id}`,
    sceneKind: (id: string) => `장면에는 이미지 또는 영상 자산만 사용할 수 있습니다: ${id}`,
    sceneDuration: (id: string) => `장면 길이는 0보다 커야 합니다: ${id}`,
    badAudio: (id: string) => `사용할 수 없는 오디오 자산입니다: ${id}`,
    tooLong: (sec: number) => `타임라인 총 길이는 300초를 넘을 수 없습니다: ${sec}초`,
    timelineLabel: '생성할 영상 타임라인',
    timelineNotFound: (filePath: string) => `타임라인을 찾을 수 없습니다: ${filePath}`,
    timelineMismatch: 'timeline.json이 현재 project.json과 다른 프로젝트에 속합니다. 타임라인을 다시 생성하세요.',
    timelineSettings: 'timeline.json의 출력 설정이 현재 프로젝트 설정과 다릅니다. 타임라인을 다시 생성하세요.',
  },
  {
    noScenes: 'The AI did not produce a valid scene list. Try again.',
    projectExists: (projectPath: string) => `A video project already exists: ${projectPath}\nSet overwrite=true explicitly to overwrite it.`,
    aiProjectLabel: 'AI-generated video project',
    agentProjectLabel: 'Agent-written video project',
    projectNotFound: (filePath: string) => `Video project not found: ${filePath}`,
    assetsMismatch: 'assets.json belongs to a different project than the current project.json. Re-plan the project or restore the asset manifest.',
    assetPathInvalid: (p: string) => `The asset file must be an existing absolute path: ${p}`,
    assetLabel: 'Video asset to register',
    filePathInvalid: 'filePath must be an existing absolute path.',
    noTimelineScenes: 'A timeline needs at least one scene.',
    unknownAsset: (id: string) => `Unregistered assetId: ${id}`,
    notRenderable: (id: string) => `Asset not allowed for rendering: ${id}`,
    sceneKind: (id: string) => `Scenes can use only image or video assets: ${id}`,
    sceneDuration: (id: string) => `Scene duration must be greater than 0: ${id}`,
    badAudio: (id: string) => `Unusable audio asset: ${id}`,
    tooLong: (sec: number) => `Total timeline duration cannot exceed 300 seconds: ${sec}s`,
    timelineLabel: 'Video timeline to create',
    timelineNotFound: (filePath: string) => `Timeline not found: ${filePath}`,
    timelineMismatch: 'timeline.json belongs to a different project than the current project.json. Regenerate the timeline.',
    timelineSettings: 'The output settings in timeline.json differ from the current project settings. Regenerate the timeline.',
  },
);

function dimensions(aspectRatio: VideoAspectRatio): { width: number; height: number } {
  if (aspectRatio === '16:9') return { width: 1920, height: 1080 };
  if (aspectRatio === '1:1') return { width: 1080, height: 1080 };
  return { width: 1080, height: 1920 };
}

function normalizeScenes(raw: Partial<VideoScenePlan>[], targetDurationSec: number): VideoScenePlan[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(M().noScenes);
  }
  const maxScenes = Math.min(12, Math.max(1, Math.floor(targetDurationSec)));
  const scenes = raw.slice(0, maxScenes).map((scene, index) => ({
    id: scene.id?.trim() || `scene-${index + 1}`,
    durationSec: Number.isFinite(scene.durationSec) && Number(scene.durationSec) > 0 ? Number(scene.durationSec) : 1,
    narration: scene.narration?.trim() || '',
    onScreenText: scene.onScreenText?.trim() || '',
    visualPrompt: scene.visualPrompt?.trim() || '',
    searchQuery: scene.searchQuery?.trim() || scene.visualPrompt?.trim() || '',
  }));
  const weightTotal = scenes.reduce((sum, scene) => sum + scene.durationSec, 0);
  const distributable = targetDurationSec - scenes.length;
  const normalized = scenes.map((scene) => ({
    ...scene,
    durationSec: Math.round((1 + distributable * (scene.durationSec / weightTotal)) * 10) / 10,
  }));
  const roundedTotal = normalized.reduce((sum, scene) => sum + scene.durationSec, 0);
  const adjustmentIndex = normalized.reduce(
    (best, scene, index) => scene.durationSec > normalized[best].durationSec ? index : best,
    0,
  );
  normalized[adjustmentIndex].durationSec = Math.round(
    (normalized[adjustmentIndex].durationSec + targetDurationSec - roundedTotal) * 10,
  ) / 10;
  return normalized;
}

export interface PlanStoryInput {
  projectDir: string;
  title: string;
  story: string;
  language: string;
  aspectRatio: VideoAspectRatio;
  targetDurationSec: number;
  style?: string;
  overwrite?: boolean;
}

export async function planStory(input: PlanStoryInput): Promise<VideoProject> {
  const projectDir = requireAbsolutePath(input.projectDir, 'projectDir');
  const projectPath = path.join(projectDir, PROJECT_FILE);
  if (existsSync(projectPath) && !input.overwrite) {
    throw new Error(M().projectExists(projectPath));
  }

  const client = await requireApiKey();
  const response = await client.messages.create({
    model: AI_MODEL,
    max_tokens: 3000,
    system: [
      '당신은 숏폼 영상 스토리보드 디렉터입니다.',
      '사용자의 이야기에서 핵심 메시지를 보존하고 장면별 시각 계획을 만드세요.',
      '반드시 설명이나 마크다운 없이 유효한 JSON만 반환하세요.',
    ].join(' '),
    messages: [{
      role: 'user',
      content: [
        `제목: ${input.title}`,
        `언어: ${input.language}`,
        `목표 길이: ${input.targetDurationSec}초`,
        `화면비: ${input.aspectRatio}`,
        input.style ? `스타일: ${input.style}` : '',
        '',
        '이야기:',
        input.story,
        '',
        '다음 JSON 형식으로 3~12개 장면을 만드세요:',
        '{"scenes":[{"id":"scene-1","durationSec":5,"narration":"...","onScreenText":"...","visualPrompt":"...","searchQuery":"..."}]}',
        'onScreenText는 짧게, visualPrompt는 이미지 생성용, searchQuery는 스톡 영상 검색용 영문 검색어로 작성하세요.',
      ].filter(Boolean).join('\n'),
    }],
  });
  const text = response.content[0]?.type === 'text' ? response.content[0].text : '';
  const parsed = parseJsonResponse<{ scenes?: Partial<VideoScenePlan>[] }>(text);
  const dims = dimensions(input.aspectRatio);
  const project = parseFile(projectSchema, {
    version: 1,
    projectId: randomUUID(),
    title: input.title,
    story: input.story,
    language: input.language,
    createdAt: new Date().toISOString(),
    settings: {
      aspectRatio: input.aspectRatio,
      ...dims,
      fps: 30,
      targetDurationSec: input.targetDurationSec,
      style: input.style,
    },
    scenes: normalizeScenes(parsed.scenes ?? [], input.targetDurationSec),
  }, M().aiProjectLabel);

  persistProject(projectDir, project, input.overwrite === true);
  return project;
}

function persistProject(projectDir: string, project: VideoProject, overwrite: boolean): void {
  const projectPath = path.join(projectDir, PROJECT_FILE);
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(path.join(projectDir, 'assets', 'stock'), { recursive: true });
  mkdirSync(path.join(projectDir, 'assets', 'generated'), { recursive: true });
  mkdirSync(path.join(projectDir, 'assets', 'local'), { recursive: true });
  mkdirSync(path.join(projectDir, 'research'), { recursive: true });
  mkdirSync(path.join(projectDir, 'render'), { recursive: true });
  mkdirSync(path.join(projectDir, '.jobs'), { recursive: true });
  if (existsSync(projectPath) && overwrite) {
    const archiveDir = path.join(projectDir, '.history', `${Date.now()}-${project.projectId}`);
    mkdirSync(archiveDir, { recursive: true });
    for (const name of [PROJECT_FILE, ASSET_FILE, TIMELINE_FILE]) {
      const source = path.join(projectDir, name);
      if (existsSync(source)) copyFileSync(source, path.join(archiveDir, name));
    }
    const oldTimeline = path.join(projectDir, TIMELINE_FILE);
    if (existsSync(oldTimeline)) unlinkSync(oldTimeline);
  }
  writeJsonAtomic(projectPath, project);
  writeJsonAtomic(path.join(projectDir, ASSET_FILE), {
    version: 1,
    projectId: project.projectId,
    assets: [],
  } satisfies VideoAssetManifest);
}

export interface SavePlanInput {
  projectDir: string;
  title: string;
  story: string;
  language: string;
  aspectRatio: VideoAspectRatio;
  targetDurationSec: number;
  scenes: Array<Partial<VideoScenePlan> & Pick<VideoScenePlan, 'durationSec'>>;
  style?: string;
  overwrite?: boolean;
}

/**
 * 에이전트(구독 세션)가 직접 작성한 스토리보드를 API 키 없이 project.json으로 저장한다.
 * video_plan_from_story(ANTHROPIC_API_KEY 필요)의 무료 대안.
 * 장면 길이 합계가 targetDurationSec와 일치해야 projectSchema 검증을 통과한다.
 */
export function savePlan(input: SavePlanInput): VideoProject {
  const projectDir = requireAbsolutePath(input.projectDir, 'projectDir');
  const projectPath = path.join(projectDir, PROJECT_FILE);
  if (existsSync(projectPath) && !input.overwrite) {
    throw new Error(M().projectExists(projectPath));
  }
  const dims = dimensions(input.aspectRatio);
  const project = parseFile(projectSchema, {
    version: 1,
    projectId: randomUUID(),
    title: input.title,
    story: input.story,
    language: input.language,
    createdAt: new Date().toISOString(),
    settings: {
      aspectRatio: input.aspectRatio,
      ...dims,
      fps: 30,
      targetDurationSec: input.targetDurationSec,
      style: input.style,
    },
    scenes: input.scenes.map((scene, index) => ({
      id: scene.id?.trim() || `scene-${index + 1}`,
      durationSec: scene.durationSec,
      narration: scene.narration?.trim() ?? '',
      onScreenText: scene.onScreenText?.trim() ?? '',
      visualPrompt: scene.visualPrompt?.trim() ?? '',
      searchQuery: scene.searchQuery?.trim() || scene.visualPrompt?.trim() || '',
    })),
  }, M().agentProjectLabel);

  persistProject(projectDir, project, input.overwrite === true);
  return project;
}

export function loadProject(projectDir: string): VideoProject {
  const dir = requireAbsolutePath(projectDir, 'projectDir');
  const filePath = path.join(dir, PROJECT_FILE);
  if (!existsSync(filePath)) throw new Error(M().projectNotFound(filePath));
  return parseFile(projectSchema, readJson(filePath), filePath);
}

export function loadAssets(projectDir: string): VideoAssetManifest {
  const dir = requireAbsolutePath(projectDir, 'projectDir');
  const project = loadProject(dir);
  const filePath = path.join(dir, ASSET_FILE);
  if (!existsSync(filePath)) return { version: 1, projectId: project.projectId, assets: [] };
  const manifest = parseFile(assetManifestSchema, readJson(filePath), filePath);
  if (manifest.projectId !== project.projectId) {
    throw new Error(M().assetsMismatch);
  }
  return manifest;
}

export function sha256File(filePath: string): string {
  const hash = createHash('sha256');
  const fd = openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead = 0;
    do {
      bytesRead = readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead > 0) hash.update(buffer.subarray(0, bytesRead));
    } while (bytesRead > 0);
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

export function registerAsset(projectDir: string, asset: Omit<VideoAsset, 'createdAt' | 'sha256'>): VideoAsset {
  const dir = requireAbsolutePath(projectDir, 'projectDir');
  loadProject(dir);
  if (!path.isAbsolute(asset.path) || !existsSync(asset.path) || !statSync(asset.path).isFile()) {
    throw new Error(M().assetPathInvalid(asset.path));
  }
  const entry = parseFile(assetSchema, {
    ...asset,
    path: path.resolve(asset.path),
    sha256: sha256File(asset.path),
    createdAt: new Date().toISOString(),
  }, M().assetLabel);
  const manifest = loadAssets(dir);
  manifest.assets = [...manifest.assets.filter((item) => item.id !== entry.id), entry];
  writeJsonAtomic(path.join(dir, ASSET_FILE), manifest);
  return entry;
}

export interface AddLocalAssetInput {
  projectDir: string;
  filePath: string;
  kind: VideoAssetKind;
  sourceType: Extract<VideoAssetSource, 'user-owned' | 'licensed'>;
  license: string;
  author?: string;
  attribution?: string;
}

export function addLocalAsset(input: AddLocalAssetInput): VideoAsset {
  const projectDir = requireAbsolutePath(input.projectDir, 'projectDir');
  if (!path.isAbsolute(input.filePath) || !existsSync(input.filePath)) {
    throw new Error(M().filePathInvalid);
  }
  const id = `local-${randomUUID()}`;
  const ext = path.extname(input.filePath).toLowerCase();
  const destination = path.join(projectDir, 'assets', 'local', `${id}${ext}`);
  mkdirSync(path.dirname(destination), { recursive: true });
  copyFileSync(input.filePath, destination);
  return registerAsset(projectDir, {
    id,
    kind: input.kind,
    sourceType: input.sourceType,
    path: destination,
    license: input.license,
    author: input.author,
    attribution: input.attribution,
    allowedForRendering: true,
  });
}

export function buildTimeline(
  projectDir: string,
  scenes: VideoTimelineScene[],
  audioAssetId?: string,
  captionStyle?: VideoCaptionStyle,
  narrationAssetId?: string,
): VideoTimeline {
  const dir = requireAbsolutePath(projectDir, 'projectDir');
  const project = loadProject(dir);
  const manifest = loadAssets(dir);
  if (scenes.length === 0) throw new Error(M().noTimelineScenes);

  const byId = new Map(manifest.assets.map((asset) => [asset.id, asset]));
  for (const scene of scenes) {
    const asset = byId.get(scene.assetId);
    if (!asset) throw new Error(M().unknownAsset(scene.assetId));
    if (!asset.allowedForRendering || asset.sourceType === 'reference-only') {
      throw new Error(M().notRenderable(scene.assetId));
    }
    if (asset.kind !== 'image' && asset.kind !== 'video') {
      throw new Error(M().sceneKind(scene.assetId));
    }
    if (!Number.isFinite(scene.durationSec) || scene.durationSec <= 0) {
      throw new Error(M().sceneDuration(scene.id));
    }
  }
  for (const audioId of [audioAssetId, narrationAssetId]) {
    if (!audioId) continue;
    const audio = byId.get(audioId);
    if (!audio || audio.kind !== 'audio' || !audio.allowedForRendering) {
      throw new Error(M().badAudio(audioId));
    }
  }

  const totalDurationSec = scenes.reduce((sum, scene) => sum + scene.durationSec, 0);
  if (totalDurationSec > 300) throw new Error(M().tooLong(totalDurationSec));
  const timeline = parseFile(timelineSchema, {
    version: 1,
    projectId: project.projectId,
    createdAt: new Date().toISOString(),
    width: project.settings.width,
    height: project.settings.height,
    fps: project.settings.fps,
    totalDurationSec,
    scenes,
    audioAssetId,
    narrationAssetId,
    captionStyle,
  }, M().timelineLabel);
  writeJsonAtomic(path.join(dir, TIMELINE_FILE), timeline);
  return timeline;
}

export function loadTimeline(projectDir: string): VideoTimeline {
  const dir = requireAbsolutePath(projectDir, 'projectDir');
  const project = loadProject(dir);
  const filePath = path.join(dir, TIMELINE_FILE);
  if (!existsSync(filePath)) throw new Error(M().timelineNotFound(filePath));
  const timeline = parseFile(timelineSchema, readJson(filePath), filePath);
  if (timeline.projectId !== project.projectId) {
    throw new Error(M().timelineMismatch);
  }
  if (
    timeline.width !== project.settings.width ||
    timeline.height !== project.settings.height ||
    timeline.fps !== project.settings.fps
  ) {
    throw new Error(M().timelineSettings);
  }
  return timeline;
}

export const __testing = { dimensions, normalizeScenes };
