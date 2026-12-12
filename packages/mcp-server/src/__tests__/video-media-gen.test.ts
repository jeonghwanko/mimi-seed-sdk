import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildNarrationMixArgs,
  generateNarration,
  hasMp3Signature,
  planNarration,
  speechSecondsFrom,
} from '../video/narration.js';
import { listWindowsVoices, speakToWav, wavSeconds } from '../video/windows-voice.js';
import {
  assertOutputUrl,
  assertQueueUrl,
  getClipStatus,
  previewClips,
  submitClips,
  __testing as clipTesting,
} from '../video/clips.js';
import { buildTimeline, loadAssets, registerAsset } from '../video/project.js';
import { buildFfmpegPlan, MUSIC_UNDER_NARRATION } from '../video/render.js';
import type { VideoProject } from '../video/types.js';

const PROJECT_ID = '00000000-0000-4000-8000-000000000002';
const dirs: string[] = [];
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(64)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(64)]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function fixtureProject(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mimi-seed-mediagen-'));
  dirs.push(dir);
  const project: VideoProject = {
    version: 1,
    projectId: PROJECT_ID,
    title: 'Test',
    story: 'A test story',
    language: 'ko',
    createdAt: new Date(0).toISOString(),
    settings: { aspectRatio: '9:16', width: 1080, height: 1920, fps: 30, targetDurationSec: 6 },
    scenes: [
      { id: 'intro', durationSec: 3, narration: 'Hello there', onScreenText: '', visualPrompt: 'a sunrise', searchQuery: 'sunrise' },
      { id: 'quiet', durationSec: 3, narration: '', onScreenText: '', visualPrompt: 'a quiet street', searchQuery: 'street' },
    ],
  };
  writeFileSync(path.join(dir, 'project.json'), JSON.stringify(project));
  writeFileSync(path.join(dir, 'assets.json'), JSON.stringify({ version: 1, projectId: PROJECT_ID, assets: [] }));
  return dir;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const fetchMock = vi.fn<(input: string | URL, init?: RequestInit) => Promise<Response>>();
const calls = () => fetchMock.mock.calls.map(([input, init]) => ({
  url: String(input),
  method: init?.method ?? 'GET',
  headers: new Headers(init?.headers),
  body: typeof init?.body === 'string' ? init.body : undefined,
}));

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('ELEVENLABS_API_KEY', 'test-eleven-key');
  vi.stubEnv('FAL_KEY', 'test-fal-key');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('narration', () => {
  it('pads each scene to its length and fills scenes without narration with silence', () => {
    const args = buildNarrationMixArgs([
      { sceneSec: 3, audioPath: '/tmp/a.mp3' },
      { sceneSec: 2.5 },
    ], '/tmp/out.m4a');
    expect(args.filter((a) => a === '-i')).toHaveLength(1);
    const graph = args[args.indexOf('-filter_complex') + 1];
    expect(graph).toContain('[0:a]aformat=sample_rates=44100:channel_layouts=stereo,apad,atrim=0:3,');
    expect(graph).toContain('anullsrc=r=44100:cl=stereo,atrim=0:2.5');
    expect(graph).toContain('[s0][s1]concat=n=2:v=0:a=1[out]');
    expect(args.at(-1)).toBe('/tmp/out.m4a');
  });

  it('measures speech from the last character end time and rejects non-MP3 audio', () => {
    const body = {
      audio_base64: MP3.toString('base64'),
      alignment: { characters: ['H', 'i'], character_start_times_seconds: [0, 0.4], character_end_times_seconds: [0.4, 1.25] },
    };
    expect(speechSecondsFrom(body).speechSec).toBe(1.25);
    expect(() => speechSecondsFrom({ ...body, audio_base64: Buffer.from('<html>').toString('base64') })).toThrow();
    expect(() => speechSecondsFrom({ audio_base64: MP3.toString('base64') })).toThrow();
    expect(hasMp3Signature(Buffer.from([0xff, 0xfb, 0x90]))).toBe(true);
  });

  it('plans only scenes with narration and bills only uncached characters', () => {
    const dir = fixtureProject();
    const plan = planNarration({ projectDir: dir, voiceId: 'voice123' });
    expect(plan.segments.map((s) => s.sceneId)).toEqual(['intro']);
    expect(plan.billableCharacters).toBe('Hello there'.length);
  });

  it('returns overruns instead of registering a track, and reuses paid scene audio on retry', async () => {
    const dir = fixtureProject();
    fetchMock.mockResolvedValue(json({
      audio_base64: MP3.toString('base64'),
      alignment: { characters: [], character_start_times_seconds: [], character_end_times_seconds: [4.2] },
    }));
    const first = await generateNarration({ projectDir: dir, voiceId: 'voice123' });
    expect(first.registered).toBe(false);
    expect(first).toMatchObject({ overruns: [{ sceneId: 'intro', speechSec: 4.2, sceneSec: 3 }] });
    const [call] = calls();
    expect(call.url).toBe('https://api.elevenlabs.io/v1/text-to-speech/voice123/with-timestamps?output_format=mp3_44100_128');
    expect(call.headers.get('xi-api-key')).toBe('test-eleven-key');
    expect(JSON.parse(call.body!)).toEqual({ text: 'Hello there', model_id: 'eleven_multilingual_v2' });
    expect(loadAssets(dir).assets).toHaveLength(0);

    const second = await generateNarration({ projectDir: dir, voiceId: 'voice123' });
    expect(second.registered).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(planNarration({ projectDir: dir, voiceId: 'voice123' }).billableCharacters).toBe(0);
  });

  it('keeps the ElevenLabs cache key and needs a voiceId only for ElevenLabs', () => {
    const dir = fixtureProject();
    expect(() => planNarration({ projectDir: dir })).toThrow(/voiceId/);
    expect(() => planNarration({ projectDir: dir, voiceId: 'Microsoft Heami Desktop' })).toThrow(/voiceId/);
    const eleven = planNarration({ projectDir: dir, voiceId: 'voice123' });
    expect(eleven.segments[0].audioPath).toMatch(/\.mp3$/);
    const windows = planNarration({ projectDir: dir, engine: 'windows' });
    expect(windows).toMatchObject({ engine: 'windows', voiceId: 'auto:ko', billableCharacters: 0 });
    expect(windows.segments[0].audioPath).toMatch(/\.wav$/);
    expect(planNarration({ projectDir: dir, engine: 'windows', voiceId: 'Microsoft Heami Desktop' }).segments[0].audioPath)
      .not.toBe(windows.segments[0].audioPath);
    expect(() => planNarration({ projectDir: dir, engine: 'windows', voiceId: 'x"; Remove-Item' })).toThrow(/voiceId/);
  });
});

describe('windows voice', () => {
  function wav(byteRate: number, dataBytes: number, extraChunk = false): Buffer {
    const fmt = Buffer.alloc(24);
    fmt.write('fmt ', 0, 'ascii');
    fmt.writeUInt32LE(16, 4);
    fmt.writeUInt16LE(1, 8);
    fmt.writeUInt16LE(1, 10);
    fmt.writeUInt32LE(byteRate / 2, 12);
    fmt.writeUInt32LE(byteRate, 16);
    const list = Buffer.from('LIST\x03\x00\x00\x00abc\x00', 'latin1');
    const data = Buffer.alloc(8 + dataBytes);
    data.write('data', 0, 'ascii');
    data.writeUInt32LE(dataBytes, 4);
    const body = Buffer.concat([Buffer.from('WAVE'), fmt, ...(extraChunk ? [list] : []), data]);
    const head = Buffer.alloc(8);
    head.write('RIFF', 0, 'ascii');
    head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body]);
  }

  it('measures WAV length from the header, past odd-sized chunks', () => {
    expect(wavSeconds(wav(44_100, 22_050))).toBe(0.5);
    expect(wavSeconds(wav(32_000, 64_000, true))).toBe(2);
    expect(() => wavSeconds(MP3)).toThrow();
  });

  // PowerShell 호출마다 제품의 120초 제한이 먼저 적용되도록 한다.
  it.runIf(process.platform === 'win32')('설치된 음성 언어로 WAV 를 만든다', async () => {
    const voices = await listWindowsVoices();
    expect(voices.length).toBeGreaterThan(0);
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mimi-seed-winvoice-'));
    dirs.push(dir);
    const out = path.join(dir, 'a.wav');
    const made = await speakToWav('Hello "there"; $env:PATH `whoami`', out, { lang: voices[0].culture });
    expect(made.voice).toMatch(/\S/);
    expect(made.speechSec).toBeGreaterThan(0.3);
    expect(readFileSync(out).toString('ascii', 0, 4)).toBe('RIFF');
  }, 250_000);

  it.runIf(process.platform === 'win32')('미설치 언어는 기본 음성으로 대체하지 않는다', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mimi-seed-winvoice-'));
    dirs.push(dir);
    await expect(speakToWav('hi', path.join(dir, 'b.wav'), { lang: 'xx' })).rejects.toThrow(/No installed Windows voice/);
  }, 130_000);
});

describe('render with narration', () => {
  function withAudio(dir: string) {
    const file = (name: string, bytes: Buffer) => {
      const p = path.join(dir, name);
      writeFileSync(p, bytes);
      return p;
    };
    const base = { sourceType: 'user-owned' as const, license: 'test', allowedForRendering: true };
    registerAsset(dir, { ...base, id: 'img', kind: 'image', path: file('img.png', PNG) });
    registerAsset(dir, { ...base, id: 'music', kind: 'audio', path: file('music.mp3', MP3) });
    registerAsset(dir, { ...base, id: 'voice', kind: 'audio', path: file('voice.m4a', MP3) });
  }
  const scenes = [{ id: 'intro', assetId: 'img', durationSec: 3 }, { id: 'quiet', assetId: 'img', durationSec: 3 }];

  it('plays narration once, padded to the video length, with no -shortest', () => {
    const dir = fixtureProject();
    withAudio(dir);
    buildTimeline(dir, scenes, undefined, undefined, 'voice');
    const { args } = buildFfmpegPlan(dir, path.join(dir, 'out.mp4'), '00000000-0000-4000-8000-0000000000aa');
    const voiceInput = args.indexOf(path.join(dir, 'voice.m4a'));
    expect(args[voiceInput - 2]).not.toBe('-stream_loop');
    const graph = args[args.indexOf('-filter_complex') + 1];
    expect(graph).toContain('[2:a]apad,atrim=0:6,asetpts=PTS-STARTPTS[nar]');
    expect(args).toContain('[aout]');
    expect(args).not.toContain('-shortest');
  });

  it('lowers looping music under the narration', () => {
    const dir = fixtureProject();
    withAudio(dir);
    buildTimeline(dir, scenes, 'music', undefined, 'voice');
    const { args } = buildFfmpegPlan(dir, path.join(dir, 'out.mp4'), '00000000-0000-4000-8000-0000000000ab');
    const graph = args[args.indexOf('-filter_complex') + 1];
    expect(graph).toContain(`[2:a]volume=${MUSIC_UNDER_NARRATION},atrim=0:6`);
    expect(graph).toContain('[3:a]apad');
    expect(graph).toContain('[nar][bg]amix=inputs=2:duration=first:normalize=0[aout]');
  });

  it('keeps music-only timelines unchanged', () => {
    const dir = fixtureProject();
    withAudio(dir);
    buildTimeline(dir, scenes, 'music');
    const { args } = buildFfmpegPlan(dir, path.join(dir, 'out.mp4'), '00000000-0000-4000-8000-0000000000ac');
    expect(args).toContain('-shortest');
    expect(args).toContain('2:a:0');
  });
});

describe('fal clips', () => {
  const model = 'fal-ai/example/video-model/text-to-video';
  const queued = {
    status: 'IN_QUEUE',
    request_id: 'req-1',
    status_url: 'https://queue.fal.run/fal-ai/example/requests/req-1/status',
    response_url: 'https://queue.fal.run/fal-ai/example/requests/req-1',
  };

  it('only sends the key to the queue host and only downloads from fal output hosts', () => {
    expect(() => assertQueueUrl('https://queue.fal.run/x/requests/1')).not.toThrow();
    expect(() => assertQueueUrl('https://evil.example/queue.fal.run')).toThrow();
    expect(() => assertQueueUrl('http://queue.fal.run/x')).toThrow();
    expect(() => assertOutputUrl('https://v3.fal.media/files/x.mp4')).not.toThrow();
    expect(() => assertOutputUrl('https://storage.googleapis.com/falserverless/x.mp4')).not.toThrow();
    expect(() => assertOutputUrl('https://storage.googleapis.com/other-bucket/x.mp4')).toThrow();
    expect(() => assertOutputUrl('https://fal.media.evil.example/x.mp4')).toThrow();
  });

  it('previews without network and names the local file that would be uploaded', () => {
    const dir = fixtureProject();
    const img = path.join(dir, 'still.png');
    writeFileSync(img, PNG);
    registerAsset(dir, { id: 'still', kind: 'image', sourceType: 'user-owned', path: img, license: 'test', allowedForRendering: true });
    const preview = previewClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro', imageAssetId: 'still' }] });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(preview.clips[0]).toMatchObject({
      prompt: 'a sunrise',
      durationSec: 3,
      uploadsLocalFile: { path: img, to: 'fal' },
    });
  });

  it('records the job before submitting and refuses a duplicate unless resubmit', async () => {
    const dir = fixtureProject();
    fetchMock.mockResolvedValueOnce(json(queued));
    const result = await submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }] });
    const [call] = calls();
    expect(call.url).toBe(`https://queue.fal.run/${model}`);
    expect(call.headers.get('authorization')).toBe('Key test-fal-key');
    expect(JSON.parse(call.body!)).toEqual({ prompt: 'a sunrise', aspect_ratio: '9:16', duration: '3' });
    const [job] = clipTesting.listJobs(dir);
    expect(job).toMatchObject({ id: result.jobs[0].clipJobId, status: 'submitted', providerRequestId: 'req-1' });

    await expect(submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }] })).rejects.toThrow(/resubmit/);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(json({ ...queued, request_id: 'req-2' }));
    await submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }], resubmit: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('같은 요청을 한 번에 두 번 제출하면 미리보기와 전송 모두 거부한다', async () => {
    const dir = fixtureProject();
    const input = { projectDir: dir, model, scenes: [{ sceneId: 'intro' }, { sceneId: 'intro' }], resubmit: true };
    expect(() => previewClips(input)).toThrow(/intro/);
    await expect(submitClips(input)).rejects.toThrow(/intro/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(clipTesting.listJobs(dir)).toEqual([]);
  });

  it('응답 본문 유실 시 앞선 작업과 현재 예약을 보존하고 중단한다', async () => {
    const dir = fixtureProject();
    const lost = json(queued);
    await lost.text();
    fetchMock.mockResolvedValueOnce(json(queued)).mockResolvedValueOnce(lost);
    const result = await submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }, { sceneId: 'quiet' }] });
    expect(result.jobs.map((job) => job.status)).toEqual(['submitted', 'pending']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('제출 시간 초과는 결과 불명으로 유지하고 중복 전송을 차단한다', async () => {
    const input = { projectDir: fixtureProject(), model, scenes: [{ sceneId: 'intro' }] };
    fetchMock.mockResolvedValueOnce(json({}, 408));
    expect((await submitClips(input)).jobs[0].status).toBe('pending');
    await expect(submitClips(input)).rejects.toThrow(/pending/);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('생성 완료 후 결과 조회 서버 오류가 나도 유료 재제출은 차단한다', async () => {
    const input = { projectDir: fixtureProject(), model, scenes: [{ sceneId: 'intro' }] };
    fetchMock.mockResolvedValueOnce(json(queued)).mockResolvedValueOnce(json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(json({}, 501));
    const { jobs } = await submitClips(input);
    await expect(getClipStatus(input.projectDir, jobs[0].clipJobId)).rejects.toThrow(/501/);
    await expect(submitClips(input)).rejects.toThrow(/resubmit/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    fetchMock.mockResolvedValueOnce(json({}, 400));
    await getClipStatus(input.projectDir, jobs[0].clipJobId);
    expect(String(fetchMock.mock.calls[3][0])).toBe(queued.response_url);
  });

  it('생성은 끝났지만 영상 URL을 읽을 수 없는 경우에도 중복 과금을 방지한다', async () => {
    const input = { projectDir: fixtureProject(), model, scenes: [{ sceneId: 'intro' }] };
    fetchMock.mockResolvedValueOnce(json(queued)).mockResolvedValueOnce(json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(json({ videos: [] }));
    const { jobs } = await submitClips(input);
    expect(await getClipStatus(input.projectDir, jobs[0].clipJobId)).toMatchObject({
      status: 'failed', generationComplete: true,
    });
    await expect(submitClips(input)).rejects.toThrow(/resubmit/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps an unclear submit pending and stops sending the remaining scenes', async () => {
    const dir = fixtureProject();
    fetchMock.mockResolvedValueOnce(new Response('upstream down', { status: 502 }));
    const result = await submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }, { sceneId: 'quiet' }] });
    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0].status).toBe('pending');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }] })).rejects.toThrow(/pending/);
  });

  it('marks a rejected (4xx) submit failed so it can be retried', async () => {
    const dir = fixtureProject();
    fetchMock.mockResolvedValueOnce(json({ detail: 'bad input' }, 422));
    const result = await submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }] });
    expect(result.jobs[0].status).toBe('failed');
    fetchMock.mockResolvedValueOnce(json(queued));
    await expect(submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }] })).resolves.toBeTruthy();
  });

  it('polls, saves the output URL, downloads without the key, and is idempotent afterwards', async () => {
    const dir = fixtureProject();
    fetchMock.mockResolvedValueOnce(json(queued));
    const { jobs: [{ clipJobId }] } = await submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }] });

    fetchMock.mockResolvedValueOnce(json({ status: 'IN_PROGRESS' }, 202));
    expect((await getClipStatus(dir, clipJobId)).status).toBe('running');

    fetchMock
      .mockResolvedValueOnce(json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(json({ video: { url: 'https://v3.fal.media/files/out.mp4' } }))
      .mockResolvedValueOnce(new Response(MP4, { status: 200, headers: { 'content-type': 'video/mp4' } }));
    const done = await getClipStatus(dir, clipJobId);
    expect(done.status).toBe('succeeded');
    expect('asset' in done && done.asset).toMatchObject({ kind: 'video', sourceType: 'generated', provider: `fal:${model}` });
    const download = calls().at(-1)!;
    expect(download.url).toBe('https://v3.fal.media/files/out.mp4');
    expect(download.headers.get('authorization')).toBeNull();
    expect(existsSync(path.join(dir, 'assets', 'generated', `fal-${clipJobId}.mp4`))).toBe(true);

    const before = fetchMock.mock.calls.length;
    expect((await getClipStatus(dir, clipJobId)).status).toBe('succeeded');
    expect(fetchMock.mock.calls.length).toBe(before);
  });

  it('treats COMPLETED with an error as a failure', async () => {
    const dir = fixtureProject();
    fetchMock.mockResolvedValueOnce(json(queued));
    const { jobs: [{ clipJobId }] } = await submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }] });
    fetchMock.mockResolvedValueOnce(json({ status: 'COMPLETED', error: 'content policy', error_type: 'bad_request' }));
    const job = await getClipStatus(dir, clipJobId);
    expect(job).toMatchObject({ status: 'failed', error: 'bad_request: content policy' });
  });

  it('refuses a stored status URL that points at another host', async () => {
    const dir = fixtureProject();
    fetchMock.mockResolvedValueOnce(json(queued));
    const { jobs: [{ clipJobId }] } = await submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }] });
    const file = clipTesting.clipJobPath(dir, clipJobId);
    const record = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...record, statusUrl: 'https://evil.example/status' }));
    await expect(getClipStatus(dir, clipJobId)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps earlier job ids and the request id when a queue URL leaves the fal queue host', async () => {
    const dir = fixtureProject();
    mkdirSync(path.join(dir, '.jobs'), { recursive: true });
    fetchMock
      .mockResolvedValueOnce(json(queued))
      .mockResolvedValueOnce(json({ ...queued, request_id: 'req-2', status_url: 'https://evil.example/status' }));
    const result = await submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }, { sceneId: 'quiet' }] });
    expect(result.jobs.map((j) => j.status)).toEqual(['submitted', 'pending']);
    const second = clipTesting.listJobs(dir).find((j) => j.sceneId === 'quiet')!;
    expect(second).toMatchObject({ status: 'pending', providerRequestId: 'req-2' });
    expect(second.statusUrl).toBeUndefined();
    expect(second.error).toContain('req-2');
    expect(second.error).not.toMatch(/resubmit=true/);
    const status = await getClipStatus(dir, second.id);
    expect('hint' in status && status.hint).toContain('req-2');
  });

  it('keeps a paid result URL when its host is not on the download allowlist', async () => {
    const dir = fixtureProject();
    fetchMock.mockResolvedValueOnce(json(queued));
    const { jobs: [{ clipJobId }] } = await submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }] });
    fetchMock
      .mockResolvedValueOnce(json({ status: 'COMPLETED' }))
      .mockResolvedValueOnce(json({ video: { url: 'https://cdn.unknown.example/out.mp4' } }));
    const job = await getClipStatus(dir, clipJobId);
    expect(job).toMatchObject({ status: 'failed', outputUrl: 'https://cdn.unknown.example/out.mp4' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // 이미 돈을 낸 결과가 있으므로 같은 요청을 다시 사지 않는다.
    await expect(submitClips({ projectDir: dir, model, scenes: [{ sceneId: 'intro' }] })).rejects.toThrow(/resubmit/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
