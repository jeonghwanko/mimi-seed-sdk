import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { catalog } from '#core/lang.js';
import { formatAss, resolveCaptionStyle } from './captions.js';
import { readJson, writeJsonAtomic } from './files.js';
import { loadAssets, loadProject, loadTimeline } from './project.js';
import { parseFile, renderJobSchema } from './schemas.js';
import type { VideoAsset, VideoRenderJob } from './types.js';

const execFileAsync = promisify(execFile);

const M = catalog(
  {
    sceneAsset: (id: string) => `렌더링할 수 없는 장면 자산입니다: ${id}`,
    audioAsset: (id: string) => `렌더링할 수 없는 오디오 자산입니다: ${id}`,
    ffmpegPathInvalid: (why: string, ffmpegPath: string) => `ffmpegPath 는 로컬 ffmpeg 실행 파일(ffmpeg 또는 ffmpeg.exe)의 절대경로여야 합니다 (${why}): ${ffmpegPath}`,
    whyUnc: 'UNC·네트워크·장치 경로는 허용하지 않음',
    whyNul: 'NUL 문자',
    whyNotAbsolute: '로컬 절대경로가 아님',
    whyName: '파일 이름이 ffmpeg 가 아님',
    whyMissing: '파일이 없음',
    whyLinkNetwork: '링크가 네트워크 경로를 가리킴',
    whyLinkName: '링크 대상 이름이 ffmpeg 가 아님',
    whyNotFile: '일반 파일이 아님',
    ffmpegUnavailable: (command: string) => `FFmpeg를 실행할 수 없습니다: ${command}\nFFmpeg를 설치해 PATH 에 두거나 MIMI_SEED_FFMPEG_PATH (ffprobe 는 MIMI_SEED_FFPROBE_PATH) 환경변수에 절대경로를 지정하세요. / Install FFmpeg on PATH or set MIMI_SEED_FFMPEG_PATH (and MIMI_SEED_FFPROBE_PATH) to its absolute path.`,
    renderRunning: (lockPath: string) => `같은 출력 파일의 렌더 작업이 이미 실행 중입니다: ${lockPath}`,
    outputExists: (outputPath: string) => `출력 파일이 이미 존재합니다: ${outputPath}\noverwriteOutput=true로 명시해야 덮어씁니다.`,
    ffmpegExit: (code: number | null) => `FFmpeg가 종료 코드 ${code}로 실패했습니다.`,
    jobNotFound: (jobId: string) => `렌더 작업을 찾을 수 없습니다: ${jobId}`,
    queuedStale: '렌더 작업이 시작 대기 상태에서 중단되었습니다. 다시 렌더하세요.',
    runningDead: '렌더 프로세스가 더 이상 실행 중이지 않습니다. 호스트 또는 MCP가 중단되었을 수 있습니다.',
    filePathInvalid: 'filePath는 존재하는 절대경로여야 합니다.',
    noVideoStream: '비디오 스트림이 없습니다.',
    codec: (codec: string) => `권장 코덱 H.264가 아닙니다: ${codec}`,
    pixFmt: (fmt: string) => `권장 픽셀 포맷 yuv420p가 아닙니다: ${fmt}`,
  },
  {
    sceneAsset: (id: string) => `Scene asset cannot be rendered: ${id}`,
    audioAsset: (id: string) => `Audio asset cannot be rendered: ${id}`,
    ffmpegPathInvalid: (why: string, ffmpegPath: string) => `ffmpegPath must be the absolute path of a local ffmpeg executable (ffmpeg or ffmpeg.exe) (${why}): ${ffmpegPath}`,
    whyUnc: 'UNC, network, and device paths are not allowed',
    whyNul: 'NUL character',
    whyNotAbsolute: 'not a local absolute path',
    whyName: 'file name is not ffmpeg',
    whyMissing: 'file does not exist',
    whyLinkNetwork: 'link points to a network path',
    whyLinkName: 'link target name is not ffmpeg',
    whyNotFile: 'not a regular file',
    ffmpegUnavailable: (command: string) => `Cannot run FFmpeg: ${command}\nInstall FFmpeg on PATH or set MIMI_SEED_FFMPEG_PATH (and MIMI_SEED_FFPROBE_PATH) to its absolute path.`,
    renderRunning: (lockPath: string) => `A render job for the same output file is already running: ${lockPath}`,
    outputExists: (outputPath: string) => `The output file already exists: ${outputPath}\nSet overwriteOutput=true explicitly to overwrite it.`,
    ffmpegExit: (code: number | null) => `FFmpeg failed with exit code ${code}.`,
    jobNotFound: (jobId: string) => `Render job not found: ${jobId}`,
    queuedStale: 'The render job stopped while waiting to start. Render again.',
    runningDead: 'The render process is no longer running. The host or the MCP server may have stopped.',
    filePathInvalid: 'filePath must be an existing absolute path.',
    noVideoStream: 'No video stream.',
    codec: (codec: string) => `Not the recommended codec H.264: ${codec}`,
    pixFmt: (fmt: string) => `Not the recommended pixel format yuv420p: ${fmt}`,
  },
);

/** 내레이션 아래 배경음 크기 (약 -12 dB). 덕킹 대신 고정 게인 — 설계 문서 §9 Q4. */
export const MUSIC_UNDER_NARRATION = 0.25;

/**
 * 짧은 FFmpeg 작업을 동기적으로(호출 안에서) 돌린다 — 내레이션 트랙 합치기처럼 수 초면 끝나는 일.
 * 긴 렌더는 startRender 의 비동기 작업을 쓴다. 실행 파일은 렌더와 같은 규칙(MIMI_SEED_FFMPEG_PATH / PATH)으로 고른다.
 */
export async function runFfmpeg(args: string[], cwd: string): Promise<void> {
  const ffmpeg = process.env.MIMI_SEED_FFMPEG_PATH ?? 'ffmpeg';
  await verifyExecutable(ffmpeg);
  try {
    await execFileAsync(ffmpeg, ['-nostdin', '-y', ...args], {
      cwd,
      timeout: 120_000,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    const raw = (error as { stderr?: string | Buffer }).stderr;
    const stderr = typeof raw === 'string' ? raw : raw?.toString('utf8') ?? '';
    throw new Error(`${M().ffmpegExit((error as { code?: number }).code ?? null)}\n${stderr.split(/\r?\n/).slice(-15).join('\n')}`, { cause: error });
  }
}

function jobPath(projectDir: string, jobId: string): string {
  return path.join(path.resolve(projectDir), '.jobs', `${jobId}.json`);
}

function updateJob(projectDir: string, jobId: string, patch: Partial<VideoRenderJob>): VideoRenderJob {
  const filePath = jobPath(projectDir, jobId);
  const current = parseFile(renderJobSchema, readJson(filePath), filePath);
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  writeJsonAtomic(filePath, next);
  return next;
}

function processAlive(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readTail(filePath: string, maxBytes = 64 * 1024): string {
  const size = statSync(filePath).size;
  const length = Math.min(size, maxBytes);
  const buffer = Buffer.alloc(length);
  const fd = openSync(filePath, 'r');
  try {
    readSync(fd, buffer, 0, length, Math.max(0, size - length));
  } finally {
    closeSync(fd);
  }
  return buffer.toString('utf8');
}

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

  const args: string[] = ['-nostdin', '-y'];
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

const FFMPEG_BASENAME = /^ffmpeg(\.exe)?$/i;

/**
 * 도구 인자로 받은 ffmpegPath 검증 (2026-09 보안 점검).
 *
 * 예전엔 ffmpegPath 를 그대로 execFile 했다 — `-version` 을 붙여 실행하므로 모델이나
 * 프롬프트 주입이 넘긴 임의 실행 파일(`/bin/sh`, 받은 스크립트 등)이 그대로 돌았다.
 * 이제 MCP 도구 스키마에서는 ffmpegPath 를 아예 받지 않는다 (환경변수 / PATH 만). 이 검사는
 * 내부 호출부(startRender / validateVideo 의 인자)를 위한 두 번째 방어선이다.
 *
 * 파일 이름만 보면 부족하다: Windows 에서 `\\host\share\ffmpeg.exe`, `//host/share/ffmpeg.exe`,
 * `\\host@SSL\DavWWWRoot\ffmpeg.exe` 는 원격 바이너리 실행이 되고, 경로에 접근하는 순간
 * NTLM 해시가 원격 호스트로 나간다. 그래서 **파일시스템에 손대기 전에** UNC·장치 경로를
 * 거부하고, 로컬 절대경로만 realpath 로 풀어 실제 파일인지·이름이 ffmpeg 인지 확인한다.
 * 환경변수(MIMI_SEED_FFMPEG_PATH 등)는 사용자가 직접 설정한 값이라 여기서 막지 않는다.
 */
export function assertFfmpegPath(ffmpegPath: string): string {
  const reject = (why: string): never => {
    throw new Error(M().ffmpegPathInvalid(why, ffmpegPath));
  };
  // 구분자는 양쪽 다 본다 — POSIX 의 path.basename 은 백슬래시를 구분자로 보지 않는다.
  const baseName = (p: string) => p.split(/[\\/]/).pop() ?? '';
  if (/^[\\/]{2}/.test(ffmpegPath)) reject(M().whyUnc);
  if (ffmpegPath.includes('\0')) reject(M().whyNul);
  const localAbsolute = process.platform === 'win32'
    ? /^[A-Za-z]:[\\/]/.test(ffmpegPath)
    : ffmpegPath.startsWith('/');
  if (!localAbsolute) reject(M().whyNotAbsolute);
  if (!FFMPEG_BASENAME.test(baseName(ffmpegPath))) reject(M().whyName);

  let real: string;
  try {
    real = realpathSync(ffmpegPath);
  } catch {
    return reject(M().whyMissing);
  }
  // 심볼릭 링크·정션이 네트워크 경로나 다른 실행 파일로 이어지는 경우도 막는다.
  if (/^[\\/]{2}/.test(real)) reject(M().whyLinkNetwork);
  if (!FFMPEG_BASENAME.test(baseName(real))) reject(M().whyLinkName);
  if (!statSync(real).isFile()) reject(M().whyNotFile);
  return real;
}

async function verifyExecutable(command: string): Promise<void> {
  try {
    await execFileAsync(command, ['-version'], { timeout: 10_000, windowsHide: true });
  } catch (error) {
    throw new Error(M().ffmpegUnavailable(command), { cause: error });
  }
}

export interface StartRenderInput {
  projectDir: string;
  outputFileName?: string;
  ffmpegPath?: string;
  overwriteOutput?: boolean;
}

function acquireOutputLock(lockPath: string, projectDir: string, jobId: string): void {
  const tryCreate = () => {
    const fd = openSync(lockPath, 'wx');
    try {
      writeFileSync(fd, jobId, 'utf8');
    } finally {
      closeSync(fd);
    }
  };
  try {
    tryCreate();
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }

  let active = false;
  try {
    const existingId = readFileSync(lockPath, 'utf8').trim();
    const existingPath = jobPath(projectDir, existingId);
    if (existsSync(existingPath)) {
      const existing = parseFile(renderJobSchema, readJson(existingPath), existingPath);
      const queuedRecently = existing.status === 'queued' && Date.now() - Date.parse(existing.updatedAt) < 60_000;
      active = queuedRecently || (existing.status === 'running' && processAlive(existing.pid));
    }
  } catch {
    // 잠금·작업 파일을 못 읽으면 살아 있는 렌더를 증명할 수 없어 오래된 잠금으로 본다 (작업 파일은 원자적 쓰기)
    active = false;
  }
  if (active) throw new Error(M().renderRunning(lockPath));
  unlinkSync(lockPath);
  tryCreate();
}

export async function startRender(input: StartRenderInput): Promise<VideoRenderJob> {
  const projectDir = path.resolve(input.projectDir);
  loadProject(projectDir);
  loadTimeline(projectDir);
  const ffmpeg = (input.ffmpegPath !== undefined ? assertFfmpegPath(input.ffmpegPath) : undefined)
    ?? process.env.MIMI_SEED_FFMPEG_PATH ?? 'ffmpeg';
  await verifyExecutable(ffmpeg);

  const safeOutputName = (input.outputFileName ?? 'output.mp4')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'output.mp4';
  const finalName = safeOutputName.toLowerCase().endsWith('.mp4') ? safeOutputName : `${safeOutputName}.mp4`;
  const outputPath = path.join(projectDir, 'render', finalName);
  if (existsSync(outputPath) && !input.overwriteOutput) {
    throw new Error(M().outputExists(outputPath));
  }
  const id = randomUUID();
  const logPath = path.join(projectDir, '.jobs', `${id}.log`);
  const lockPath = `${outputPath}.render.lock`;
  mkdirSync(path.dirname(logPath), { recursive: true });
  mkdirSync(path.dirname(outputPath), { recursive: true });
  const plan = buildFfmpegPlan(projectDir, outputPath, id);
  const now = new Date().toISOString();
  const job: VideoRenderJob = {
    id,
    status: 'queued',
    createdAt: now,
    updatedAt: now,
    projectDir,
    outputPath,
    logPath,
  };
  writeJsonAtomic(jobPath(projectDir, id), job);
  try {
    acquireOutputLock(lockPath, projectDir, id);
  } catch (error) {
    updateJob(projectDir, id, { status: 'failed', error: (error as Error).message });
    throw error;
  }

  const logStream = createWriteStream(logPath, { flags: 'a' });
  let child;
  try {
    child = spawn(ffmpeg, plan.args, {
      cwd: projectDir,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  } catch (error) {
    logStream.end();
    unlinkSync(lockPath);
    updateJob(projectDir, id, { status: 'failed', error: (error as Error).message });
    throw error;
  }
  child.stderr?.pipe(logStream);
  updateJob(projectDir, id, { status: 'running', pid: child.pid });
  let settled = false;
  const finalize = (patch: Partial<VideoRenderJob>) => {
    if (settled) return;
    settled = true;
    logStream.end();
    try {
      if (existsSync(lockPath)) unlinkSync(lockPath);
    } finally {
      updateJob(projectDir, id, patch);
    }
  };
  child.on('error', (error) => {
    finalize({ status: 'failed', error: error.message });
  });
  child.on('close', (code) => {
    finalize({
      status: code === 0 ? 'completed' : 'failed',
      exitCode: code,
      error: code === 0 ? undefined : M().ffmpegExit(code),
    });
  });
  return JSON.parse(readFileSync(jobPath(projectDir, id), 'utf8')) as VideoRenderJob;
}

export function getRenderJob(projectDir: string, jobId: string): VideoRenderJob & { logTail?: string } {
  const filePath = jobPath(projectDir, jobId);
  if (!existsSync(filePath)) throw new Error(M().jobNotFound(jobId));
  let job = parseFile(renderJobSchema, readJson(filePath), filePath);
  const queuedStale = job.status === 'queued' && Date.now() - Date.parse(job.updatedAt) >= 60_000;
  const runningDead = job.status === 'running' &&
    Date.now() - Date.parse(job.updatedAt) >= 5_000 &&
    !processAlive(job.pid);
  if (queuedStale || runningDead) {
    job = updateJob(projectDir, jobId, {
      status: 'failed',
      error: queuedStale
        ? M().queuedStale
        : M().runningDead,
    });
    const lockPath = `${job.outputPath}.render.lock`;
    try {
      if (existsSync(lockPath) && readFileSync(lockPath, 'utf8').trim() === jobId) unlinkSync(lockPath);
    } catch {
      // A concurrent render may have already replaced or removed the stale lock.
    }
  }
  let logTail: string | undefined;
  if (job.status === 'failed' && existsSync(job.logPath)) {
    logTail = readTail(job.logPath).split(/\r?\n/).slice(-30).join('\n');
  }
  return { ...job, logTail };
}

function ffprobeFor(ffmpegPath?: string): string {
  // 환경변수보다 먼저 검사한다 — 잘못된 인자가 환경변수 때문에 조용히 무시되면 안 된다.
  const checked = ffmpegPath !== undefined ? assertFfmpegPath(ffmpegPath) : undefined;
  const configured = process.env.MIMI_SEED_FFPROBE_PATH;
  if (configured) return configured;
  if (checked) {
    // 검증된(realpath 로 푼) 로컬 ffmpeg 옆의 ffprobe — 원격/링크 우회 경로를 다시 쓰지 않는다.
    const ext = path.extname(checked);
    return path.join(path.dirname(checked), `ffprobe${ext}`);
  }
  return 'ffprobe';
}

export async function validateVideo(
  filePath: string,
  ffmpegPath?: string,
): Promise<{ valid: boolean; format: unknown; streams: unknown[]; issues: string[] }> {
  if (!path.isAbsolute(filePath) || !existsSync(filePath)) {
    throw new Error(M().filePathInvalid);
  }
  const ffprobe = ffprobeFor(ffmpegPath);
  const { stdout } = await execFileAsync(ffprobe, [
    '-v', 'error',
    '-show_entries', 'format=duration,size,bit_rate,format_name:stream=index,codec_name,codec_type,width,height,r_frame_rate,pix_fmt',
    '-of', 'json',
    filePath,
  ], { timeout: 30_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 });
  const data = JSON.parse(stdout) as { format?: Record<string, unknown>; streams?: Array<Record<string, unknown>> };
  const streams = data.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const issues: string[] = [];
  if (!video) issues.push(M().noVideoStream);
  if (video && video.codec_name !== 'h264') issues.push(M().codec(String(video.codec_name)));
  if (video && video.pix_fmt !== 'yuv420p') issues.push(M().pixFmt(String(video.pix_fmt)));
  return { valid: issues.length === 0, format: data.format ?? {}, streams, issues };
}

export const __testing = { ffprobeFor, processAlive, acquireOutputLock, readTail };
