import { execFile } from 'node:child_process';
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { renderMessages as M } from './render-messages.js';

const execFileAsync = promisify(execFile);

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

export async function verifyExecutable(command: string): Promise<void> {
  try {
    await execFileAsync(command, ['-version'], { timeout: 10_000, windowsHide: true });
  } catch (error) {
    throw new Error(M().ffmpegUnavailable(command), { cause: error });
  }
}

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

export function ffprobeFor(ffmpegPath?: string): string {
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
