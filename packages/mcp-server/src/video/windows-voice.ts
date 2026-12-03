// Windows 기본 목소리 — 키 없이 이 컴퓨터에 깔린 음성(System.Speech)으로 장면 음성을 만든다.
//
// - 돈이 들지 않고 인터넷도 쓰지 않는다. 대신 Windows 에서만 되고, 소리는 기계 느낌이 난다.
// - 문구와 경로는 명령줄이 아니라 환경변수와 임시 파일로 넘긴다 (따옴표·명령 끼워 넣기 걱정 없음).
// - 음성 길이는 만든 WAV 머리에서 잰다 (ElevenLabs 처럼 글자별 시각을 주지 않으므로).

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { catalog } from '#core/lang.js';

const execFileAsync = promisify(execFile);

const M = catalog(
  {
    notWindows: '❌ Windows 기본 목소리는 Windows 에서만 쓸 수 있습니다. engine 을 elevenlabs 로 바꾸세요.',
    failed: (detail: string) => `Windows 목소리로 음성을 만들지 못했습니다: ${detail}`,
    badWav: 'Windows 목소리가 만든 파일이 올바른 WAV 가 아닙니다.',
  },
  {
    notWindows: '❌ The Windows built-in voice only works on Windows. Switch engine to elevenlabs.',
    failed: (detail: string) => `The Windows voice could not make the audio: ${detail}`,
    badWav: 'The file made by the Windows voice is not a valid WAV.',
  },
);

/** Windows 음성 이름 (예: "Microsoft Heami Desktop"). 따옴표·세미콜론 같은 글자는 받지 않는다. */
export const WINDOWS_VOICE = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,99}$/;
const TIMEOUT_MS = 120_000;

function assertWindows(): void {
  if (process.platform !== 'win32') throw new Error(M().notWindows);
}

/** 스크립트는 고정 문자열이다. 바뀌는 값은 모두 MIMI_TTS_* 환경변수로 들어간다. */
async function runPowerShell(script: string, env: Record<string, string>): Promise<string> {
  assertWindows();
  // 오류는 한 줄 글로 stderr 에 쓴다 (그냥 두면 -EncodedCommand 의 오류가 CLIXML 덩어리로 나온다).
  // 출력 인코딩을 UTF-8 로 먼저 바꿔 Windows 가 한국어로 낸 오류도 깨지지 않게 한다.
  const wrapped = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    `try {\n${script}\n} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }`,
  ].join('\n');
  const encoded = Buffer.from(wrapped, 'utf16le').toString('base64');
  try {
    // System.Speech 는 .NET Framework 어셈블리라 pwsh(7) 가 아니라 Windows PowerShell 로 돌린다.
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { env: { ...process.env, ...env }, timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
    );
    return stdout;
  } catch (error) {
    const raw = (error as { stderr?: string | Buffer }).stderr;
    const stderr = (typeof raw === 'string' ? raw : raw?.toString('utf8') ?? '').trim();
    const detail = stderr.split(/\r?\n/).filter(Boolean).slice(0, 3).join(' ') || (error as Error).message;
    throw new Error(M().failed(detail.slice(0, 500)), { cause: error });
  }
}

const LIST_SCRIPT = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $list = @($s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object {
    [pscustomobject]@{ name = $_.VoiceInfo.Name; culture = $_.VoiceInfo.Culture.Name; gender = [string]$_.VoiceInfo.Gender }
  })
  [Console]::Out.Write((ConvertTo-Json -InputObject $list -Compress))
} finally { $s.Dispose() }
`;

export interface WindowsVoice {
  voiceId: string;
  name: string;
  culture: string;
  gender: string;
}

export async function listWindowsVoices(): Promise<WindowsVoice[]> {
  const out = await runPowerShell(LIST_SCRIPT, {});
  const parsed = JSON.parse(out.trim() || '[]') as Array<{ name?: unknown; culture?: unknown; gender?: unknown }>;
  return parsed
    .filter((v) => typeof v.name === 'string' && WINDOWS_VOICE.test(v.name))
    .map((v) => ({
      voiceId: v.name as string,
      name: v.name as string,
      culture: typeof v.culture === 'string' ? v.culture : '',
      gender: typeof v.gender === 'string' ? v.gender : '',
    }));
}

const SPEAK_SCRIPT = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  if ($env:MIMI_TTS_VOICE) {
    $s.SelectVoice($env:MIMI_TTS_VOICE)
  } else {
    $lang = $env:MIMI_TTS_LANG
    $pick = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and ($_.VoiceInfo.Culture.Name -eq $lang -or $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq $lang) } | Select-Object -First 1
    # Stop instead of reading with the default voice: an English voice reading Korean is unintelligible
    if (-not $pick) { throw "No installed Windows voice for language '$lang'. Install that language's speech pack in Windows Settings, or pass voiceId." }
    $s.SelectVoice($pick.VoiceInfo.Name)
  }
  $text = [IO.File]::ReadAllText($env:MIMI_TTS_TEXT, [Text.Encoding]::UTF8)
  $s.SetOutputToWaveFile($env:MIMI_TTS_OUT)
  $s.Speak($text)
  $s.SetOutputToNull()
  [Console]::Out.Write($s.Voice.Name)
} finally { $s.Dispose() }
`;

/** WAV(RIFF) 머리에서 소리 길이(초)를 잰다. fmt 의 초당 바이트 수와 data 크기로 계산한다. */
export function wavSeconds(bytes: Buffer): number {
  if (bytes.length < 12 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(M().badWav);
  }
  let byteRate = 0;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    if (id === 'fmt ' && offset + 16 <= bytes.length) byteRate = bytes.readUInt32LE(offset + 16);
    if (id === 'data') {
      if (!byteRate) break;
      const dataSize = Math.min(size, bytes.length - offset - 8);
      return dataSize / byteRate;
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error(M().badWav);
}

/**
 * 문구 하나를 WAV 로 만든다. voice 를 주지 않으면 lang(예: ko) 에 맞는 첫 목소리. 맞는 목소리가 없으면 실패한다.
 * 돌려주는 값: 실제로 쓴 목소리 이름과 음성 길이(초).
 */
export async function speakToWav(
  text: string,
  outPath: string,
  options: { voice?: string; lang: string },
): Promise<{ voice: string; speechSec: number }> {
  assertWindows();
  mkdirSync(path.dirname(outPath), { recursive: true });
  const textPath = path.join(path.dirname(outPath), `.tts-${randomUUID()}.txt`);
  writeFileSync(textPath, text, { encoding: 'utf8', flag: 'wx' });
  try {
    const voice = await runPowerShell(SPEAK_SCRIPT, {
      MIMI_TTS_VOICE: options.voice ?? '',
      MIMI_TTS_LANG: options.lang,
      MIMI_TTS_TEXT: textPath,
      MIMI_TTS_OUT: outPath,
    });
    return { voice: voice.trim(), speechSec: wavSeconds(readFileSync(outPath)) };
  } finally {
    try {
      unlinkSync(textPath);
    } catch {
      // 이미 지워졌으면 그만이다.
    }
  }
}
