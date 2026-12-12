import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { addLocalAsset, buildTimeline } from '../video/project.js';
import { getRenderJob, runFfmpeg, startRender, validateVideo } from '../video/render.js';
import { fixtureProject } from './video-fixture.js';

// Opt in with MIMI_SEED_TEST_FFMPEG=1. Use FFmpeg with libass/libx264 and ffprobe on PATH
// or set MIMI_SEED_FFMPEG_PATH and MIMI_SEED_FFPROBE_PATH for the test process.
it.runIf(process.env.MIMI_SEED_TEST_FFMPEG === '1')(
  '실제 FFmpeg로 자막과 오디오를 렌더하고 승인된 덮어쓰기 결과를 ffprobe로 검증한다',
  async () => {
    const projectDir = fixtureProject({ width: 180, height: 320, fps: 10 });
    const image = path.join(projectDir, '테스트 배경.png');
    const audio = path.join(projectDir, 'tone.wav');
    await runFfmpeg([
      '-f', 'lavfi', '-i', 'color=c=black:s=180x320',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5',
      '-map', '0:v', '-frames:v', '1', image,
      '-map', '1:a', audio,
    ], projectDir);
    const source = { projectDir, sourceType: 'user-owned' as const, license: 'Synthetic test media' };
    const background = addLocalAsset({ ...source, kind: 'image', filePath: image });
    const narration = addLocalAsset({ ...source, kind: 'audio', filePath: audio });
    buildTimeline(projectDir, [
      { id: 'scene-1', assetId: background.id, durationSec: 1, onScreenText: '첫 장면' },
      { id: 'scene-2', assetId: background.id, durationSec: 1, onScreenText: 'Scene 2' },
    ], undefined, undefined, narration.id);

    const output = path.join(projectDir, 'render', 'output.mp4');
    writeFileSync(output, 'original');
    await expect(startRender({ projectDir })).rejects.toThrow(/overwriteOutput/);
    expect(readFileSync(output, 'utf8')).toBe('original');

    const job = await startRender({ projectDir, overwriteOutput: true });
    const result = await vi.waitUntil(() => {
      const current = getRenderJob(projectDir, job.id);
      return current.status === 'completed' || current.status === 'failed' ? current : undefined;
    }, { timeout: 20_000, interval: 100 });
    expect(result, result.logTail).toMatchObject({ status: 'completed', exitCode: 0, outputPath: output });
    expect(existsSync(output + '.render.lock')).toBe(false);

    const media = await validateVideo(output);
    expect(media.issues).toEqual([]);
    expect(media.streams).toEqual(expect.arrayContaining([
      expect.objectContaining({ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 180, height: 320 }),
      expect.objectContaining({ codec_type: 'audio', codec_name: 'aac' }),
    ]));
    // The half-second narration must not truncate either scene.
    expect(Number((media.format as { duration: string }).duration)).toBeCloseTo(2, 1);

    // A black input has no bright pixels of its own. Check the captions in both scenes
    // without depending on platform-specific font shapes or exact codec output.
    const frames = path.join(projectDir, 'frames.gray');
    const samples = path.join(projectDir, 'audio.u8');
    await runFfmpeg([
      '-i', output,
      '-map', '0:v', '-vf', 'fps=1', '-pix_fmt', 'gray', '-f', 'rawvideo', frames,
      '-map', '0:a', '-ac', '1', '-ar', '8000', '-f', 'u8', samples,
    ], projectDir);
    const pixels = readFileSync(frames);
    const frameSize = 180 * 320;
    expect(pixels).toHaveLength(2 * frameSize);
    for (const offset of [0, frameSize]) {
      expect(pixels.subarray(offset, offset + frameSize).some((value) => value > 128)).toBe(true);
    }
    // Unsigned PCM is centered at 128. Check for a tone followed by padded silence.
    const pcm = readFileSync(samples);
    expect(pcm.length).toBeGreaterThanOrEqual(15_000);
    expect(pcm.subarray(0, 4000).some((value) => Math.abs(value - 128) > 5)).toBe(true);
    expect(pcm.subarray(8000).every((value) => Math.abs(value - 128) <= 2)).toBe(true);
  },
  45_000,
);
